import { randomUUID } from 'crypto';
import type {
  KubeActiveForward,
  KubeForwardPair,
  KubeForwardTarget,
  KubeExecOptions,
  KubeLogOptions,
  KubePodRef,
  KubeTunnelTarget,
  KubeReachability,
  KubeStreamEvent,
  KubeWatchBatch,
  KubeWriteAction,
  KubeWriteResult
} from '@ext/kubernetes/shared/types';
import type { KubeResourceKey } from './client/KubeClient';
import { KubeApiError } from './client/errors';
import { isConnectivityFailure, ReachabilityTracker, ReachabilityHeartbeat } from './reachability';
import type {
  KubeWorkerMessage,
  KubeWorkerMethod,
  KubeWorkerRequest,
  KubeWorkerResults
} from './workerProtocol';
import { CLOSED_ON_PURPOSE, errorMessage } from '@shared/utils/errors';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/main/log';

const log = rootLog.child('kube');

/** The line to one worker. A utility process in the app; a function call in tests. */
export interface KubeWorkerChannel {
  post(request: KubeWorkerRequest): void;
  onMessage(listener: (message: KubeWorkerMessage) => void): void;
  onExit(listener: (code: number | null) => void): void;
  kill(): void;
}

export type KubeWorkerFactory = () => KubeWorkerChannel;

interface Pending {
  resolve(value: unknown): void;
  reject(reason: Error): void;
  timer: NodeJS.Timeout;
}

interface WorkerEntry {
  channel: KubeWorkerChannel;
  pending: Map<number, Pending>;
  nextId: number;
  /** watchId → who is listening. */
  watches: Map<string, { ownerId: number }>;
  /**
   * streamId → the window a log or shell belongs to. A stream with a `sink` belongs to main itself (the assistant's
   * one-shot logs and exec): its events go to the sink and never to a window.
   */
  streams: Map<string, { ownerId: number; sink?: (event: KubeStreamEvent) => void }>;
  /** Streams that are a shell in a container: kept until it is ended there, which is after its window let go of it. */
  shells: Set<string>;
  /** Database tunnels this worker listens on: a tunnel lives and dies with the worker that opened it. */
  tunnels: Set<string>;
  lastUsed: number;
}

/** A local forward the user opened, as it was bound, kept by the manager so it outlives its worker. */
interface TrackedForward {
  target: KubeForwardTarget;
  /** As bound: no zero ports, so a restored forward listens where the old one did. */
  pairs: KubeForwardPair[];
  /** Set while the worker that held it is gone (or could not take it back), with what to tell the person. */
  interrupted?: string;
}

type Request<M extends KubeWorkerMethod> = Extract<KubeWorkerRequest, { method: M }>;
type ParamsOf<M extends KubeWorkerMethod> = 'params' extends keyof Request<M>
  ? {} extends Pick<Request<M>, 'params'>
    ? [params?: Request<M>['params']]
    : [params: Request<M>['params']]
  : [];

const REQUEST_TIMEOUT_MS = 90_000;
/** A worker nobody has asked anything of, and that has no watch, is stopped after this long. */
const IDLE_MS = 30 * 60 * 1000;
/** How long a closed cluster's process stays to end the shells that were open in containers. */
const SHELLS_END_MS = 3_000;

export interface KubeSessionManagerOptions {
  now?: () => number;
  deliverReachability?: (key: string, state: KubeReachability) => void;
  tracker?: ReachabilityTracker;
  heartbeat?: ReachabilityHeartbeat;
}

/**
 * The main-process side of Kubernetes: one kube-worker per open cluster, requests to it, and the
 * routing of its watch signals to the window that asked. A cluster that is being *tested* (not saved)
 * gets a worker of its own that is thrown away, so an unsaved kubeconfig can never be taken for a live
 * connection.
 */
export class KubeSessionManager {
  private readonly workers = new Map<string, WorkerEntry>();
  private readonly visibility = new Map<string, Set<number>>();
  /** cluster key → forwardId → the forward, whether its worker is alive or lost. */
  private readonly forwards = new Map<string, Map<string, TrackedForward>>();
  private onWorkerLost?: (key: string) => void;
  private readonly restoring = new Map<string, Promise<void>>();
  private sweeper?: NodeJS.Timeout;
  /** Closed clusters whose shells are still being ended. */
  private readonly ending = new Set<Promise<void>>();
  private readonly now: () => number;
  private deliverReachability?: (key: string, state: KubeReachability) => void;
  readonly tracker: ReachabilityTracker;
  readonly heartbeat: ReachabilityHeartbeat;

  constructor(
    private readonly factory: KubeWorkerFactory,
    private readonly deliver: (ownerId: number, batch: KubeWatchBatch | KubeStreamEvent) => void,
    nowOrOptions?: (() => number) | KubeSessionManagerOptions,
    deliverReachabilityArg?: (key: string, state: KubeReachability) => void
  ) {
    const opts = typeof nowOrOptions === 'object' ? nowOrOptions : undefined;
    this.now = typeof nowOrOptions === 'function' ? nowOrOptions : (opts?.now ?? Date.now);
    this.deliverReachability = opts?.deliverReachability ?? deliverReachabilityArg;

    this.tracker =
      opts?.tracker ??
      new ReachabilityTracker(state => {
        this.deliverReachability?.(state.id, state);
      }, this.now);

    this.heartbeat =
      opts?.heartbeat ??
      new ReachabilityHeartbeat({
        ping: async key => {
          await this.request(key, 'ping');
        },
        isNeeded: key => this.isWatchedOrVisible(key),
        lastTraffic: key => this.tracker.lastAnswerAt(key),
        isOk: key => this.tracker.get(key).ok,
        isSuspect: key => this.tracker.isSuspect(key),
        now: this.now
      });
  }

  /**
   * Told when a cluster's worker died while it held local forwards, so the app can open it again and put them back
   * (`restoreForwards` runs once the cluster has connected). Not told of a close the app asked for.
   */
  setOnWorkerLost(fn: (key: string) => void): void {
    this.onWorkerLost = fn;
  }

  setDeliverReachability(fn: (key: string, state: KubeReachability) => void): void {
    this.deliverReachability = fn;
  }

  getReachability(key: string): KubeReachability {
    return this.tracker.get(key);
  }

  setVisible(key: string, ownerId: number, visible: boolean): void {
    let set = this.visibility.get(key);
    if (!set) {
      set = new Set();
      this.visibility.set(key, set);
    }
    if (visible) {
      set.add(ownerId);
    } else {
      set.delete(ownerId);
      if (set.size === 0) this.visibility.delete(key);
    }
  }

  isWatchedOrVisible(key: string): boolean {
    const entry = this.workers.get(key);
    if (!entry) return false;
    if (entry.watches.size > 0 || entry.streams.size > 0) return true;
    return (this.visibility.get(key)?.size ?? 0) > 0;
  }

  has(key: string): boolean {
    return this.workers.has(key);
  }

  /** Start (or restart) the worker for `key` on this kubeconfig. */
  async open(key: string, kubeconfig: string, options: { readOnly?: boolean } = {}): Promise<void> {
    // A worker that is still there is replaced, and what it held goes with it; one that already died left its
    // forwards behind as interrupted, and this open is what puts them back.
    if (this.workers.has(key)) this.close(key);
    else this.abandon(key);
    const channel = this.factory();
    const entry: WorkerEntry = {
      channel,
      pending: new Map(),
      nextId: 1,
      watches: new Map(),
      streams: new Map(),
      shells: new Set(),
      tunnels: new Set(),
      lastUsed: this.now()
    };
    this.workers.set(key, entry);
    channel.onMessage(message => this.onMessage(key, entry, message));
    channel.onExit(() => this.onExit(key, entry));
    this.startSweeper();
    try {
      await this.send(key, entry, {
        method: 'open',
        params: { kubeconfig, readOnly: options.readOnly }
      });
      this.heartbeat.start(key);
    } catch (err) {
      this.abandon(key);
      throw err;
    }
  }

  /**
   * Stop a worker that did not come up, keeping the forwards a lost worker left behind for the next try (a deliberate
   * `close` forgets them). Nothing else of the old worker is waiting on a worker that never connected.
   */
  abandon(key: string): void {
    this.closeWorker(key);
  }

  /**
   * Put back the forwards a lost worker held, on the ports they had. A pair that cannot be bound stays listed, with why.
   * One run at a time per cluster (two connects must not both bind the same port), and a forward the person stopped while an
   * earlier one was being restored is left alone.
   */
  restoreForwards(key: string): Promise<void> {
    const running = this.restoring.get(key);
    if (running) return running;
    const started = this.restoreForwardsNow(key).finally(() => this.restoring.delete(key));
    this.restoring.set(key, started);
    return started;
  }

  private async restoreForwardsNow(key: string): Promise<void> {
    const held = this.forwards.get(key);
    const entry = this.workers.get(key);
    if (!held || !entry) return;
    for (const [forwardId, forward] of [...held]) {
      // The worker this started with is still the cluster's (a close or another crash in between ends the run).
      if (this.workers.get(key) !== entry) return;
      if (held.get(forwardId) !== forward) continue;
      if (forward.interrupted === undefined) continue;
      try {
        await this.request(key, 'forward-open', {
          forwardId,
          target: forward.target,
          pairs: forward.pairs
        });
        // Stopped by the person while it was opening: close what was just opened.
        if (held.get(forwardId) !== forward) {
          void bestEffort(
            this.request(key, 'forward-close', { forwardId }),
            'close a forward',
            log
          );
          continue;
        }
        delete forward.interrupted;
      } catch (err) {
        if (held.get(forwardId) === forward) {
          forward.interrupted = `The connection to this cluster stopped unexpectedly and the forward could not be started again: ${errorMessage(err)}`;
        }
      }
    }
  }

  /** Whether forwards are waiting to be put back for a cluster. */
  hasInterruptedForwards(key: string): boolean {
    return [...(this.forwards.get(key)?.values() ?? [])].some(f => f.interrupted !== undefined);
  }

  /** Tell the person why interrupted forwards are not running, when opening the cluster again failed. */
  noteForwardsLost(key: string, reason: string): void {
    for (const forward of this.forwards.get(key)?.values() ?? []) {
      if (forward.interrupted !== undefined) {
        forward.interrupted = `The connection to this cluster stopped unexpectedly and could not be opened again: ${reason}`;
      }
    }
  }

  async request<M extends KubeWorkerMethod>(
    key: string,
    method: M,
    ...params: ParamsOf<M>
  ): Promise<KubeWorkerResults[M]> {
    const entry = this.workers.get(key);
    if (!entry) throw new KubeApiError('This cluster is not open.');
    if (method !== 'ping') {
      entry.lastUsed = this.now();
    }
    return (await this.send(key, entry, { method, params: params[0] })) as KubeWorkerResults[M];
  }

  /** Follow a resource for a window. Returns the id its batches carry. */
  async watch(
    key: string,
    ownerId: number,
    watch: {
      watchId?: string;
      key: KubeResourceKey;
      namespace?: string;
      resourceVersion?: string;
      name?: string;
      withObject?: boolean;
      labelSelector?: string;
      fieldSelector?: string;
    }
  ): Promise<string> {
    const entry = this.workers.get(key);
    if (!entry) throw new KubeApiError('This cluster is not open.');
    const watchId = watch.watchId ?? randomUUID();
    entry.watches.set(watchId, { ownerId });
    try {
      await this.request(key, 'watch-start', {
        watchId,
        key: watch.key,
        namespace: watch.namespace,
        resourceVersion: watch.resourceVersion,
        name: watch.name,
        withObject: watch.withObject,
        labelSelector: watch.labelSelector,
        fieldSelector: watch.fieldSelector
      });
    } catch (err) {
      entry.watches.delete(watchId);
      // The worker may have started it before the answer was lost (a timeout): do not leave it running.
      void bestEffort(this.request(key, 'watch-stop', { watchId }), 'stop a watch', log);
      throw err;
    }
    return watchId;
  }

  async unwatch(key: string, watchId: string): Promise<void> {
    const entry = this.workers.get(key);
    if (!entry?.watches.delete(watchId)) return;
    await bestEffort(this.request(key, 'watch-stop', { watchId }), 'stop a watch', log);
  }

  /** Open a log or a shell for a window. Returns the id its events carry. */
  async startStream(
    key: string,
    ownerId: number,
    spec:
      | { type: 'logs'; pod: KubePodRef; options: KubeLogOptions }
      | { type: 'exec'; pod: KubePodRef; options: KubeExecOptions }
      | {
          type: 'logs-selector';
          namespace: string;
          labelSelector: string;
          container?: string;
          options: Omit<KubeLogOptions, 'container'>;
        },
    /** Main's own reader: the stream's events go here instead of to the window (see `collectOneShot`). */
    sink?: (event: KubeStreamEvent) => void
  ): Promise<string> {
    const entry = this.workers.get(key);
    if (!entry) throw new KubeApiError('This cluster is not open.');
    const streamId = randomUUID();
    entry.streams.set(streamId, { ownerId, ...(sink ? { sink } : {}) });
    if (spec.type === 'exec' && spec.options.tty !== false) entry.shells.add(streamId);
    try {
      await this.request(key, 'stream-start', { streamId, spec });
    } catch (err) {
      entry.streams.delete(streamId);
      void bestEffort(
        this.request(key, 'stream-stop', { streamId }).finally(() => entry.shells.delete(streamId)),
        'stop a stream',
        log
      );
      throw err;
    }
    return streamId;
  }

  /**
   * Make a change. `progressId` (chosen by the window, which already listens for it) names the stream a change
   * that takes a while reports on; a drain that waits is given the time it asked for on top of the usual limit.
   */
  async write(
    key: string,
    ownerId: number,
    action: KubeWriteAction,
    progressId?: string
  ): Promise<KubeWriteResult> {
    const entry = this.workers.get(key);
    if (!entry) throw new KubeApiError('This cluster is not open.');
    entry.lastUsed = this.now();
    const waitMs =
      action.type === 'drain' && action.waitSeconds ? Math.min(action.waitSeconds, 600) * 1000 : 0;
    if (progressId) entry.streams.set(progressId, { ownerId });
    try {
      return (await this.send(
        key,
        entry,
        { method: 'write', params: { action, progressId } },
        REQUEST_TIMEOUT_MS + waitMs
      )) as KubeWriteResult;
    } finally {
      if (progressId) entry.streams.delete(progressId);
    }
  }

  /** A private socket to a Service or pod of the cluster; close it with {@link closeTunnel}. */
  async openTunnel(
    key: string,
    target: KubeTunnelTarget
  ): Promise<{ tunnelId: string; socketPath: string }> {
    const tunnelId = randomUUID();
    const { socketPath } = await this.request(key, 'tunnel-open', { tunnelId, target });
    this.workers.get(key)?.tunnels.add(tunnelId);
    return { tunnelId, socketPath };
  }

  /**
   * Whether a database tunnel still leads anywhere: `closed` when its cluster is not open, `reopened` when the cluster
   * was opened again since (the worker that listened on the tunnel is gone, and a new tunnel is needed).
   */
  tunnelState(key: string, tunnelId: string): 'live' | 'closed' | 'reopened' {
    const entry = this.workers.get(key);
    if (!entry) return 'closed';
    return entry.tunnels.has(tunnelId) ? 'live' : 'reopened';
  }

  /** What the cluster said went wrong on a tunnel just now, to put in words a database error cannot. */
  async tunnelProblem(key: string, tunnelId: string): Promise<string | undefined> {
    if (!this.workers.has(key)) return undefined;
    return bestEffort(
      this.request(key, 'tunnel-problem', { tunnelId }),
      'read a tunnel problem',
      log
    );
  }

  async closeTunnel(key: string, tunnelId: string): Promise<void> {
    const entry = this.workers.get(key);
    if (!entry?.tunnels.delete(tunnelId)) return;
    await bestEffort(this.request(key, 'tunnel-close', { tunnelId }), 'close a tunnel', log);
  }

  /** Listen on 127.0.0.1 and lead to a Service or pod. It lives until closed, or until the cluster's worker does. */
  async openForward(
    key: string,
    target: KubeForwardTarget,
    pairs: KubeForwardPair[]
  ): Promise<KubeActiveForward> {
    const active = await this.request(key, 'forward-open', {
      forwardId: randomUUID(),
      target,
      pairs
    });
    let held = this.forwards.get(key);
    if (!held) this.forwards.set(key, (held = new Map()));
    held.set(active.forwardId, { target: active.target, pairs: active.pairs });
    return active;
  }

  async closeForward(key: string, forwardId: string): Promise<void> {
    const held = this.forwards.get(key);
    held?.delete(forwardId);
    if (held?.size === 0) this.forwards.delete(key);
    if (!this.workers.has(key)) return;
    await bestEffort(this.request(key, 'forward-close', { forwardId }), 'close a forward', log);
  }

  /** What is listening for a cluster; nothing when it is not open (asking does not connect). */
  async listForwards(key: string): Promise<KubeActiveForward[]> {
    const live = this.workers.has(key) ? await this.request(key, 'forward-list') : [];
    // A forward its worker lost is listed with the reason, so it does not vanish without a word.
    const lost = [...(this.forwards.get(key) ?? [])]
      .filter(
        ([forwardId, f]) =>
          f.interrupted !== undefined && !live.some(a => a.forwardId === forwardId)
      )
      .map(([forwardId, f]): KubeActiveForward => ({
        forwardId,
        target: f.target,
        pairs: f.pairs,
        problem: f.interrupted
      }));
    return [...live, ...lost];
  }

  /** Only the window that opened a stream may type into it, resize it or close it. */
  private ownedStream(key: string, ownerId: number, streamId: string): boolean {
    return this.workers.get(key)?.streams.get(streamId)?.ownerId === ownerId;
  }

  async writeStream(key: string, ownerId: number, streamId: string, data: string): Promise<void> {
    if (!this.ownedStream(key, ownerId, streamId)) return;
    await this.request(key, 'stream-write', { streamId, data });
  }

  async resizeStream(
    key: string,
    ownerId: number,
    streamId: string,
    cols: number,
    rows: number
  ): Promise<void> {
    if (!this.ownedStream(key, ownerId, streamId)) return;
    await this.request(key, 'stream-resize', { streamId, cols, rows });
  }

  async stopStream(key: string, ownerId: number, streamId: string): Promise<void> {
    if (!this.ownedStream(key, ownerId, streamId)) return;
    const entry = this.workers.get(key);
    entry?.streams.delete(streamId);
    await bestEffort(this.request(key, 'stream-stop', { streamId }), 'stop a stream', log);
    entry?.shells.delete(streamId);
  }

  /** A window went away: stop what it was watching and reading. */
  dropOwner(ownerId: number): void {
    for (const [key, set] of this.visibility) {
      set.delete(ownerId);
      if (set.size === 0) this.visibility.delete(key);
    }
    for (const [key, entry] of this.workers) {
      for (const [streamId, stream] of [...entry.streams]) {
        if (stream.ownerId === ownerId) void this.stopStream(key, ownerId, streamId);
      }
      for (const [watchId, watch] of [...entry.watches]) {
        if (watch.ownerId === ownerId) void this.unwatch(key, watchId);
      }
    }
  }

  close(key: string): void {
    this.closeWorker(key);
    // Closed on purpose: nothing is waiting to be put back.
    this.forwards.delete(key);
  }

  /** Stop the worker, if there is one. Its forwards are forgotten with it; those of one that already died are not. */
  private closeWorker(key: string): void {
    this.tracker.clear(key);
    this.visibility.delete(key);
    this.heartbeat.stop(key);
    const entry = this.workers.get(key);
    if (!entry) return;
    this.workers.delete(key);
    this.fail(
      key,
      entry,
      Object.assign(new KubeApiError('The connection to this cluster was closed.'), {
        code: CLOSED_ON_PURPOSE
      })
    );
    if (entry.shells.size === 0) {
      entry.channel.kill();
      return;
    }
    const ending = this.endShells(entry).finally(() => {
      this.ending.delete(ending);
      entry.channel.kill();
    });
    this.ending.add(ending);
  }

  /** Ends the shells of a worker that is no longer listed, in their containers. */
  private endShells(entry: WorkerEntry): Promise<void> {
    return new Promise(resolve => {
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, SHELLS_END_MS);
      const id = entry.nextId++;
      entry.pending.set(id, { resolve: done, reject: done, timer });
      try {
        entry.channel.post({ id, method: 'streams-stop' });
      } catch {
        // The process is already gone, and its shells with their connections.
        done();
      }
    });
  }

  /** Closes every cluster. Resolves when the shells that were open are ended in their containers. */
  async closeAll(): Promise<void> {
    for (const key of [...this.workers.keys()]) this.close(key);
    this.heartbeat.stopAll();
    this.visibility.clear();
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = undefined;
    await Promise.all(this.ending);
  }

  // ── internals ─────────────────────────────

  private async send(
    key: string,
    entry: WorkerEntry,
    partial: { method: string; params?: unknown },
    timeoutMs = REQUEST_TIMEOUT_MS
  ): Promise<unknown> {
    const id = entry.nextId++;
    try {
      const result = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          entry.pending.delete(id);
          reject(new KubeApiError('The cluster did not answer in time.', undefined, 'ETIMEDOUT'));
        }, timeoutMs);
        entry.pending.set(id, { resolve, reject, timer });
        entry.channel.post({ ...partial, id } as KubeWorkerRequest);
      });
      this.observe(key, partial.method, { ok: true });
      return result;
    } catch (err) {
      this.observe(key, partial.method, { ok: false, error: err });
      throw err;
    }
  }

  /**
   * What an outcome says about the cluster. Only the heartbeat's own `ping` proves it is there: the worker answers
   * some requests itself, with no network (a kind its discovery does not list is a 404, a missing metrics API is
   * remembered), so a success or a 4xx of an ordinary request is no evidence and must not hide an outage. A real
   * connectivity failure of any request is evidence against the cluster, and counts.
   */
  private observe(
    key: string,
    method: string,
    outcome: { ok: true } | { ok: false; error: unknown }
  ): void {
    if (method === 'ping') {
      this.tracker.record(key, outcome, method);
      return;
    }
    if (!outcome.ok && isConnectivityFailure(outcome.error)) {
      this.tracker.record(key, outcome, method);
    }
  }

  private onMessage(key: string, entry: WorkerEntry, message: KubeWorkerMessage): void {
    if ('type' in message && message.type === 'stream') {
      const stream = entry.streams.get(message.streamId);
      if (!stream) return;
      if (message.signal.kind === 'end') {
        entry.streams.delete(message.streamId);
        entry.shells.delete(message.streamId);
      }
      const event = { id: key, streamId: message.streamId, ...message.signal };
      if (stream.sink) stream.sink(event);
      else this.deliver(stream.ownerId, event);
      return;
    }
    if ('type' in message) {
      const watch = entry.watches.get(message.watchId);
      if (!watch) return;
      const { signal } = message;
      if (signal.kind !== 'events') entry.watches.delete(message.watchId);
      this.deliver(watch.ownerId, { id: key, watchId: message.watchId, ...signal });
      return;
    }
    const pending = entry.pending.get(message.id);
    if (!pending) return;
    entry.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.ok) pending.resolve(message.result);
    else {
      const { message: text, status, reason } = message.error;
      pending.reject(new KubeApiError(text, status, reason));
    }
  }

  private onExit(key: string, entry: WorkerEntry): void {
    if (this.workers.get(key) !== entry) return;
    this.workers.delete(key);
    // The process that talked to this cluster is gone and nothing will probe or ask again, so one failure would
    // never become two: mark the cluster down at once.
    this.tracker.record(key, { ok: false, error: { reason: 'worker' } });
    this.tracker.record(key, { ok: false, error: { reason: 'worker' } });
    this.heartbeat.stop(key);
    this.fail(
      key,
      entry,
      new KubeApiError('The process connected to this cluster stopped unexpectedly.')
    );
    // The worker's listeners died with it: keep what the person had open so it can be put back.
    const held = this.forwards.get(key);
    if (held && held.size > 0) {
      for (const forward of held.values()) {
        forward.interrupted =
          'The connection to this cluster stopped unexpectedly. Opening it again…';
      }
      this.onWorkerLost?.(key);
    }
  }

  /** Answer every request still waiting, and tell every watcher it is over. */
  private fail(key: string, entry: WorkerEntry, error: Error): void {
    for (const pending of entry.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    entry.pending.clear();
    for (const [watchId, watch] of entry.watches) {
      this.deliver(watch.ownerId, { id: key, watchId, kind: 'ended', reason: error.message });
    }
    entry.watches.clear();
    for (const [streamId, stream] of entry.streams) {
      const event = { id: key, streamId, kind: 'end' as const, reason: error.message };
      if (stream.sink) stream.sink(event);
      else this.deliver(stream.ownerId, event);
    }
    entry.streams.clear();
  }

  private startSweeper(): void {
    if (this.sweeper) return;
    this.sweeper = setInterval(() => {
      for (const [key, entry] of this.workers) {
        // In use without asking the worker anything: a forward (perhaps from another program), a database behind a
        // tunnel, a shell nobody types in and a quiet log.
        const isHeld =
          entry.watches.size > 0 ||
          entry.streams.size > 0 ||
          entry.tunnels.size > 0 ||
          (this.forwards.get(key)?.size ?? 0) > 0;
        if (!isHeld && this.now() - entry.lastUsed > IDLE_MS) this.close(key);
      }
    }, 60_000);
    this.sweeper.unref();
  }
}
