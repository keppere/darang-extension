import { KubeClient, type WatchHandle } from './client/KubeClient';
import type { StreamHandle } from './client/streams';
import type { KubeTunnel } from './client/tunnel';
import type { OpenedForward } from './client/forward';
import type { KubeActiveForward } from '@ext/kubernetes/shared/types';
import { KubeApiError } from './client/errors';
import type { KubeWorkerMessage, KubeWorkerRequest, KubeWorkerResults } from './workerProtocol';
import { errorMessage } from '@shared/utils/errors';
import { log as rootLog } from '@host/main/log';

const log = rootLog.child('kube-worker');

/**
 * What the kube-worker does with a request, apart from the process it runs in. `electron/kube-worker.ts`
 * wires this to the utility process's port; tests wire it straight to a session manager, so the manager
 * and the worker's logic are tested together without launching Electron.
 */
/** How long a tunnel's last problem is still taken as the reason a database connection just failed. */
const TUNNEL_PROBLEM_MAX_AGE_MS = 15_000;
/** A forward is open for as long as it is wanted, so what it last reported stays for longer than a failed Test's. */
const FORWARD_PROBLEM_MAX_AGE_MS = 10 * 60_000;

export function createKubeWorkerHost(send: (message: KubeWorkerMessage) => void) {
  let client: KubeClient | undefined;
  const watches = new Map<string, WatchHandle>();
  /** Watches asked to stop while they were still starting; the start must not outlive the stop. */
  const cancelled = new Set<string>();
  const starting = new Set<string>();
  const streams = new Map<string, StreamHandle>();
  const tunnels = new Map<string, KubeTunnel>();
  const forwards = new Map<string, { forward: OpenedForward; active: KubeActiveForward }>();
  /** The last thing that went wrong on each tunnel, so a database error can say why its connection closed. */
  const tunnelProblems = new Map<string, { message: string; at: number }>();
  const forwardProblems = new Map<string, { message: string; at: number }>();
  /** Streams that are opening, with what resolves once each is open, refused or cancelled. */
  const streamsStarting = new Map<string, Promise<void>>();
  const streamsCancelled = new Set<string>();
  /** Streams being stopped: a shell takes a call to its container, which the worker must live to see answered. */
  const streamsEnding = new Set<Promise<void>>();
  /** Changes that report progress, by the stream id they report on: stopping that stream cancels the wait. */
  const jobs = new Map<string, AbortController>();
  let readOnly = false;

  const requireClient = (): KubeClient => {
    if (!client) throw new KubeApiError('This cluster is not open.');
    return client;
  };

  async function run(
    request: KubeWorkerRequest
  ): Promise<KubeWorkerResults[keyof KubeWorkerResults]> {
    switch (request.method) {
      case 'open':
        for (const handle of watches.values()) handle.stop();
        watches.clear();
        void stopStreams();
        stopTunnels();
        stopForwards();
        stopJobs();
        client?.close();
        client = new KubeClient({ kubeconfig: request.params.kubeconfig });
        readOnly = !!request.params.readOnly;
        return;
      case 'connect':
        return requireClient().connect();
      case 'ping':
        return requireClient().ping(request.params?.timeoutMs);
      case 'discover':
        return requireClient().discover(request.params.refresh);
      case 'list':
        return requireClient().list(request.params.key, request.params.options);
      case 'namespaces':
        return requireClient().namespaces();
      case 'object':
        return requireClient().objectText(request.params.ref, request.params.format);
      case 'reveal':
        return requireClient().revealSecret(request.params.ref, request.params.key);
      case 'events':
        return requireClient().events(request.params.ref);
      case 'watch-start': {
        const {
          watchId,
          key,
          namespace,
          resourceVersion,
          name,
          withObject,
          labelSelector,
          fieldSelector
        } = request.params;
        watches.get(watchId)?.stop();
        starting.add(watchId);
        try {
          const handle = await requireClient().watch(
            key,
            {
              namespace,
              resourceVersion,
              name,
              withObject,
              labelSelector,
              fieldSelector
            },
            signal => {
              send({ type: 'watch', watchId, signal });
              // A watch that ended or needs a reload is over; its owner starts a new one.
              if (signal.kind !== 'events') watches.delete(watchId);
            }
          );
          if (cancelled.delete(watchId)) handle.stop();
          else watches.set(watchId, handle);
        } finally {
          starting.delete(watchId);
        }
        return;
      }
      case 'index':
        return requireClient().indexNames();
      case 'helm-releases':
        return requireClient().helmReleases(request.params.namespace);
      case 'helm-release':
        return requireClient().helmRelease(
          request.params.namespace,
          request.params.name,
          request.params.revision
        );
      case 'metrics':
        return requireClient().metrics(request.params.kind, request.params.namespace);
      case 'prom-range':
        return requireClient().promRange(request.params);
      case 'prom-test':
        return requireClient().promTest(request.params);
      case 'rbac-rules':
        return requireClient().rbacRules(request.params.namespace);
      case 'rbac-can':
        return requireClient().rbacCan(request.params.check);
      case 'rbac-who-can':
        return requireClient().rbacWhoCan(request.params.check);
      case 'write': {
        // The same switch as for a shell, for every change: a read-only cluster is read, whatever the page asks.
        if (readOnly) {
          throw new KubeApiError(
            'This cluster is read-only, so nothing can be changed. Turn read-only off in its connection settings.'
          );
        }
        const { action, progressId } = request.params;
        if (!progressId) return requireClient().write(action);
        // A change that takes a while reports on a stream the window already listens to; `end` closes it.
        const say = (line: string) =>
          send({
            type: 'stream',
            streamId: progressId,
            signal: { kind: 'data', data: `${line}\n` }
          });
        const job = new AbortController();
        jobs.set(progressId, job);
        try {
          return await requireClient().write(action, say, job.signal);
        } finally {
          jobs.delete(progressId);
          send({ type: 'stream', streamId: progressId, signal: { kind: 'end' } });
        }
      }
      case 'tunnel-open': {
        // Not gated by the read-only switch: a port-forward makes no change to the cluster's objects. What
        // the database behind it allows is that connection's own business.
        const { tunnelId, target } = request.params;
        const tunnel = await requireClient().tunnel(target, message => {
          tunnelProblems.set(tunnelId, { message, at: Date.now() });
          log.warn('tunnel problem', { message });
        });
        tunnels.set(tunnelId, tunnel);
        return { socketPath: tunnel.socketPath };
      }
      case 'forward-open': {
        // Not gated by the read-only switch (see tunnel-open): a forward changes nothing in the cluster.
        const { forwardId, target, pairs } = request.params;
        // Gone from the list as soon as it is closed, whether or not the new one opens.
        forwards.get(forwardId)?.forward.close();
        forwards.delete(forwardId);
        forwardProblems.delete(forwardId);
        const forward = await requireClient().localForward(target, pairs, message => {
          // A forward has no caller waiting for an error: the Forwards tab reads what it said from the list.
          forwardProblems.set(forwardId, { message, at: Date.now() });
          log.warn('forward problem', { message });
        });
        const active = { forwardId, target, pairs: forward.pairs };
        forwards.set(forwardId, { forward, active });
        return active;
      }
      case 'forward-close':
        forwards.get(request.params.forwardId)?.forward.close();
        forwards.delete(request.params.forwardId);
        forwardProblems.delete(request.params.forwardId);
        return;
      case 'forward-list':
        return [...forwards.values()].map(({ active }) => {
          const problem = forwardProblems.get(active.forwardId);
          return problem && Date.now() - problem.at < FORWARD_PROBLEM_MAX_AGE_MS
            ? { ...active, problem: problem.message }
            : active;
        });
      case 'tunnel-close':
        tunnels.get(request.params.tunnelId)?.close();
        tunnels.delete(request.params.tunnelId);
        tunnelProblems.delete(request.params.tunnelId);
        return;
      case 'tunnel-problem': {
        // Only a problem that is recent explains a failure that is happening now.
        const problem = tunnelProblems.get(request.params.tunnelId);
        return problem && Date.now() - problem.at < TUNNEL_PROBLEM_MAX_AGE_MS
          ? problem.message
          : undefined;
      }
      case 'stream-start': {
        const { streamId, spec } = request.params;
        // The switch is enforced here, in the process that holds the credentials, and not only in the buttons.
        if (spec.type === 'exec' && readOnly) {
          throw new KubeApiError(
            'This cluster is read-only, so a shell is not allowed. Turn read-only off in its connection settings.'
          );
        }
        const c = requireClient();
        const earlier = streams.get(streamId);
        if (earlier) void endStream(earlier);
        const { promise: settled, resolve: settle } = Promise.withResolvers<void>();
        streamsStarting.set(streamId, settled);
        // A short log can end before the call that started it returns: it must not be filed as running.
        const finished = new Set<string>();
        try {
          const onSignal = (signal: Extract<KubeWorkerMessage, { type: 'stream' }>['signal']) => {
            send({ type: 'stream', streamId, signal });
            if (signal.kind === 'end') {
              finished.add(streamId);
              streams.delete(streamId);
            }
          };
          const handle =
            spec.type === 'logs'
              ? await c.logs(spec.pod, spec.options, onSignal)
              : spec.type === 'logs-selector'
                ? await c.mergedLogs(spec, onSignal)
                : await c.exec(spec.pod, spec.options, onSignal);
          if (streamsCancelled.delete(streamId) || finished.has(streamId)) await endStream(handle);
          else streams.set(streamId, handle);
        } finally {
          streamsStarting.delete(streamId);
          streamsCancelled.delete(streamId);
          settle();
        }
        return;
      }
      case 'stream-write':
        streams.get(request.params.streamId)?.write?.(request.params.data);
        return;
      case 'stream-resize':
        streams.get(request.params.streamId)?.resize?.(request.params.cols, request.params.rows);
        return;
      case 'stream-stop': {
        const { streamId } = request.params;
        jobs.get(streamId)?.abort();
        const handle = streams.get(streamId);
        streams.delete(streamId);
        if (handle) await endStream(handle);
        const opening = streamsStarting.get(streamId);
        if (opening) {
          streamsCancelled.add(streamId);
          await opening;
        }
        return;
      }
      case 'streams-stop':
        await stopStreams();
        return;
      case 'watch-stop': {
        const { watchId } = request.params;
        watches.get(watchId)?.stop();
        watches.delete(watchId);
        if (starting.has(watchId)) cancelled.add(watchId);
        return;
      }
    }
  }

  /** A change that is waiting (a drain) stops waiting when its cluster is closed or opened afresh. */
  function stopJobs(): void {
    for (const job of jobs.values()) job.abort();
    jobs.clear();
  }

  function stopForwards(): void {
    for (const { forward } of forwards.values()) forward.close();
    forwards.clear();
    forwardProblems.clear();
  }

  function stopTunnels(): void {
    for (const tunnel of tunnels.values()) tunnel.close();
    tunnelProblems.clear();
    tunnels.clear();
  }

  async function stopStreams(): Promise<void> {
    const handles = [...streams.values()];
    streams.clear();
    for (const streamId of streamsStarting.keys()) streamsCancelled.add(streamId);
    await Promise.allSettled([
      ...handles.map(endStream),
      ...streamsEnding,
      ...streamsStarting.values()
    ]);
  }

  async function endStream(handle: StreamHandle): Promise<void> {
    const ending = Promise.resolve(handle.stop());
    streamsEnding.add(ending);
    try {
      await ending;
    } finally {
      streamsEnding.delete(ending);
    }
  }

  return {
    async handle(request: KubeWorkerRequest): Promise<void> {
      try {
        send({ id: request.id, ok: true, result: await run(request) });
      } catch (err) {
        const error = err as Partial<KubeApiError> | undefined;
        send({
          id: request.id,
          ok: false,
          error: {
            message: errorMessage(err),
            status: error?.status,
            reason: error?.reason
          }
        });
      }
    },
    close(): void {
      for (const handle of watches.values()) handle.stop();
      watches.clear();
      void stopStreams();
      stopTunnels();
      stopForwards();
      stopJobs();
      client?.close();
    }
  };
}
