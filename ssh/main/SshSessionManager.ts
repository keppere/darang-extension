import { MessageChannelMain, webContents } from 'electron';
import type { UtilityProcess, WebContents } from 'electron';
import { postToWindow, sendToWindow } from '@host/main/ipcEvents';
import type { MainContext } from '@host/main/lifecycle';
import { randomUUID } from 'crypto';
import type {
  SshAgentOpenFailure,
  SshAgentOpenOutcome,
  SshAgentOutcome,
  SshAgentRequest,
  SshChannelKind,
  SshHostConfig,
  SshSessionStatus,
  SshWorkerCommand,
  SshWorkerEvent
} from '@ext/ssh/shared/types';
import { KnownHostsRepository } from './KnownHostsRepository';
import { log as rootLog } from '@host/main/log';

const log = rootLog.child('ssh');

interface HostWorker {
  child: UtilityProcess;
  sessions: Set<string>;
}

interface SessionRecord {
  workerKey: string;
  hostId: string;
  /**
   * The window whose tab shows this session; its ports and status events go there. Null for a
   * headless (agent) session: nobody watches it, and no window closing ends it.
   */
  ownerId: number | null;
}

/** A headless session could not open; `kind` says whether a person has to act (`needs-user`). */
export class SshAgentOpenError extends Error {
  constructor(
    readonly kind: SshAgentOpenFailure,
    message: string
  ) {
    super(message);
  }
}

/**
 * Main-process side of SSH: one `ssh-worker` utility process per connected
 * host, and the bookkeeping of which window owns which session.
 *
 * Main sets up each session's MessagePort pair and then stays out of the data
 * path — keystrokes and output flow tab ↔ worker directly. What main still
 * does: answer the worker's known-hosts lookups from the local database, relay
 * session status to the owning window (so the sidebar can show it with no tab
 * mounted), and clean up when a window closes or a worker dies.
 *
 * One process per host, not one shared by all: a flood of output on one host
 * must not add input lag or delay keep-alives on another, and a crash takes
 * down only that host's sessions.
 */
class SshSessionManager {
  /** The extension's `ctx.workers`, set when it activates: a packaged extension forks through the host bootstrap. */
  private workerHost: MainContext['workers'] | undefined;
  private readonly workers = new Map<string, HostWorker>();
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly watchedOwners = new Set<number>();
  private readonly agentOpens = new Map<
    string,
    { workerKey: string; settle: (outcome: SshAgentOpenOutcome) => void }
  >();
  private readonly agentRequests = new Map<
    string,
    { workerKey: string; settle: (outcome: SshAgentOutcome) => void }
  >();

  /**
   * Start a terminal session on `config`, owned by `owner`. The session's port
   * reaches the window as an `ssh:port` event, possibly before this returns.
   *
   * A connection test gets a worker of its own: the config is unsaved and may
   * differ from the live connection to the same host, so it must never share
   * (or be reused as) that connection.
   */
  openSession(
    config: SshHostConfig,
    owner: WebContents,
    {
      kind,
      cols,
      rows,
      intervalSec,
      cwd,
      testOnly = false
    }: {
      kind: SshChannelKind;
      cols: number;
      rows: number;
      intervalSec?: number;
      cwd?: string;
      testOnly?: boolean;
    }
  ): string {
    const sessionId = randomUUID();
    const workerKey = testOnly ? `test:${sessionId}` : config.id;
    const worker = this.ensureWorker(workerKey);
    worker.sessions.add(sessionId);
    this.sessions.set(sessionId, { workerKey, hostId: config.id, ownerId: owner.id });
    this.watchOwner(owner);

    const { port1, port2 } = new MessageChannelMain();
    this.send(
      worker,
      { type: 'open-session', sessionId, kind, config, cols, rows, intervalSec, cwd, testOnly },
      [port1]
    );
    postToWindow(owner, 'ssh:port', { sessionId }, [port2]);
    return sessionId;
  }

  /**
   * Open a headless session on `config` for the assistant and wait until it is ready. It shares
   * the host's worker (and its login, if a tab already made one), but answers no question: a host
   * that cannot be logged in to from saved data rejects with `SshAgentOpenError('needs-user')`.
   */
  openAgentSession(config: SshHostConfig): Promise<string> {
    const sessionId = randomUUID();
    const workerKey = config.id;
    const worker = this.ensureWorker(workerKey);
    worker.sessions.add(sessionId);
    this.sessions.set(sessionId, { workerKey, hostId: config.id, ownerId: null });
    return new Promise<string>((resolve, reject) => {
      this.agentOpens.set(sessionId, {
        workerKey,
        settle: outcome => {
          if (outcome.ok) resolve(sessionId);
          else {
            // The worker already dropped the session; forget it here too.
            this.sessions.delete(sessionId);
            worker.sessions.delete(sessionId);
            reject(new SshAgentOpenError(outcome.kind, outcome.error));
          }
        }
      });
      this.send(worker, { type: 'agent-open', sessionId, config });
    });
  }

  /**
   * One request on an agent session. Never rejects: a session that is gone, or a worker that dies
   * meanwhile, answers `closed`. `signal` stops the request in the worker.
   */
  agentRequest(
    sessionId: string,
    request: SshAgentRequest,
    signal?: AbortSignal
  ): Promise<SshAgentOutcome> {
    const record = this.sessions.get(sessionId);
    const worker = record && this.workers.get(record.workerKey);
    if (!record || !worker) {
      return Promise.resolve({ ok: false, code: 'closed', error: 'This SSH session has ended.' });
    }
    const requestId = randomUUID();
    return new Promise<SshAgentOutcome>(resolve => {
      const onAbort = () => this.send(worker, { type: 'agent-abort', requestId });
      this.agentRequests.set(requestId, {
        workerKey: record.workerKey,
        settle: outcome => {
          signal?.removeEventListener('abort', onAbort);
          resolve(outcome);
        }
      });
      if (signal?.aborted) onAbort();
      else signal?.addEventListener('abort', onAbort, { once: true });
      this.send(worker, { type: 'agent-request', sessionId, requestId, request });
    });
  }

  /**
   * Give a window a fresh port onto a live session — a tab that remounted, a
   * renderer that reloaded. False when the session no longer exists (the app
   * restarted, or it ended), so the tab can show itself disconnected.
   */
  attach(sessionId: string, owner: WebContents): boolean {
    const record = this.sessions.get(sessionId);
    const worker = record && this.workers.get(record.workerKey);
    // A headless session has no tab; a window must not be able to take one over.
    if (!record || !worker || record.ownerId === null) return false;
    record.ownerId = owner.id;
    this.watchOwner(owner);
    const { port1, port2 } = new MessageChannelMain();
    this.send(worker, { type: 'attach', sessionId }, [port1]);
    postToWindow(owner, 'ssh:port', { sessionId }, [port2]);
    return true;
  }

  closeSession(sessionId: string): void {
    const record = this.sessions.get(sessionId);
    if (!record) return;
    this.sessions.delete(sessionId);
    const worker = this.workers.get(record.workerKey);
    if (!worker) return;
    worker.sessions.delete(sessionId);
    this.send(worker, { type: 'close-session', sessionId });
  }

  /** Called once from `activate` with the extension's `ctx.workers`. */
  useWorkers(workers: MainContext['workers']): void {
    this.workerHost = workers;
  }

  /** End every session on a host — it was deleted. */
  closeHost(hostId: string): void {
    for (const [sessionId, record] of this.sessions) {
      if (record.hostId === hostId) this.closeSession(sessionId);
    }
  }

  /** End everything — sign-out, or the app is quitting. */
  closeAll(): void {
    for (const worker of this.workers.values()) worker.child.kill();
    for (const key of [...this.workers.keys()]) this.failAgentWork(key, 'Disconnected.');
    this.workers.clear();
    this.sessions.clear();
  }

  private ensureWorker(key: string): HostWorker {
    const existing = this.workers.get(key);
    if (existing) return existing;

    if (!this.workerHost) throw new Error('The SSH extension is not active.');
    const child = this.workerHost.fork('ssh-worker', { serviceName: 'Darang SSH' });
    const worker: HostWorker = { child, sessions: new Set() };
    this.workers.set(key, worker);

    child.on('message', (event: SshWorkerEvent) => this.onWorkerEvent(key, worker, event));
    child.on('exit', code => {
      if (this.workers.get(key) !== worker) return;
      this.workers.delete(key);
      this.failAgentWork(key, 'The SSH connection process stopped unexpectedly.');
      // Sessions still listed here did not end on their own: the process died.
      for (const sessionId of worker.sessions) {
        this.emitStatus(sessionId, {
          state: 'closed',
          reason:
            code === 0
              ? 'Disconnected.'
              : 'The SSH connection process stopped unexpectedly. Press Enter to reconnect.'
        });
        this.sessions.delete(sessionId);
      }
      worker.sessions.clear();
    });
    return worker;
  }

  private onWorkerEvent(key: string, worker: HostWorker, event: SshWorkerEvent): void {
    switch (event.type) {
      case 'known-hosts-lookup': {
        let entries: ReturnType<typeof KnownHostsRepository.lookup> = [];
        try {
          entries = KnownHostsRepository.lookup(event.host, event.port);
        } catch (err) {
          log.error('known-hosts lookup failed', err);
        }
        this.send(worker, { type: 'known-hosts', requestId: event.requestId, entries });
        return;
      }
      case 'known-hosts-save':
        try {
          KnownHostsRepository.save(event.entry);
        } catch (err) {
          log.error('known-hosts save failed', err);
        }
        return;
      case 'session-status':
        this.emitStatus(event.sessionId, event.status);
        if (event.status.state === 'closed' || event.status.state === 'error') {
          worker.sessions.delete(event.sessionId);
          this.sessions.delete(event.sessionId);
        }
        return;
      case 'agent-opened': {
        const pending = this.agentOpens.get(event.sessionId);
        this.agentOpens.delete(event.sessionId);
        pending?.settle(event.outcome);
        return;
      }
      case 'agent-response': {
        const pending = this.agentRequests.get(event.requestId);
        this.agentRequests.delete(event.requestId);
        pending?.settle(event.outcome);
        return;
      }
      case 'idle':
        if (worker.sessions.size === 0 && this.workers.get(key) === worker) {
          this.workers.delete(key);
          worker.child.kill();
        }
        return;
    }
  }

  /** Session status to the owning window, for views with no port of their own (the sidebar). */
  private emitStatus(sessionId: string, status: SshSessionStatus): void {
    const record = this.sessions.get(sessionId);
    if (!record || record.ownerId === null) return;
    const owner = webContents.fromId(record.ownerId);
    if (owner && !owner.isDestroyed()) {
      sendToWindow(owner, 'ssh:session-status', { sessionId, hostId: record.hostId, status });
    }
  }

  /** A worker is gone: every agent open and request waiting on it is answered, never left hanging. */
  private failAgentWork(workerKey: string, reason: string): void {
    for (const [sessionId, pending] of [...this.agentOpens]) {
      if (pending.workerKey !== workerKey) continue;
      this.agentOpens.delete(sessionId);
      pending.settle({ ok: false, kind: 'unreachable', error: reason });
    }
    for (const [requestId, pending] of [...this.agentRequests]) {
      if (pending.workerKey !== workerKey) continue;
      this.agentRequests.delete(requestId);
      pending.settle({ ok: false, code: 'closed', error: reason });
    }
  }

  /** A closed window takes its sessions with it — nothing could ever show them again. */
  private watchOwner(owner: WebContents): void {
    if (this.watchedOwners.has(owner.id)) return;
    this.watchedOwners.add(owner.id);
    const ownerId = owner.id;
    owner.once('destroyed', () => {
      this.watchedOwners.delete(ownerId);
      for (const [sessionId, record] of this.sessions) {
        if (record.ownerId === ownerId) this.closeSession(sessionId);
      }
    });
  }

  private send(worker: HostWorker, command: SshWorkerCommand, ports?: Electron.MessagePortMain[]) {
    worker.child.postMessage(command, ports);
  }
}

export const sshSessionManager = new SshSessionManager();
