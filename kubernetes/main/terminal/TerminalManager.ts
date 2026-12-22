import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { writePrivateKubeconfig } from '../kubectl';
import { baseEnvironment } from '../client/execCredential';
import { chooseShell } from './shell';
import { existsSync } from 'node:fs';
import type { PtyHost } from '@host/main/terminal';
import type { PtyWorkerMessage } from '@host/main/terminal';
import type { KubeStreamEvent } from '@ext/kubernetes/shared/types';
import { clamp } from '@shared/utils/math';

const MAX_TERMINALS_PER_WINDOW = 8;
const MAX_WRITE_BYTES = 1024 * 1024; // 1 MiB per write call
const MIN_COL_ROW = 1;
const MAX_COL_ROW = 500;
const FLUSH_INTERVAL_MS = 16; // coalesce output at most 16 ms

function clampTerminalSize(size: number): number {
  if (typeof size !== 'number' || Number.isNaN(size)) return MIN_COL_ROW;
  return clamp(size, MIN_COL_ROW, MAX_COL_ROW);
}

interface Session {
  ownerId: number;
  clusterId: string;
  kubeconfDir: { remove(): void };
  pendingData: string[];
  flushTimer: ReturnType<typeof setTimeout> | undefined;
  /** Set while the worker has not answered the spawn; calling it fails the `open()` that waits. */
  failOpen?: (err: Error) => void;
}

/**
 * Manages PTY sessions on top of a PtyHost. Each open terminal is one streamId
 * (a UUID). Owner scoping, caps, coalescing, and kubeconfig lifecycle live here.
 */
export class TerminalManager {
  private readonly sessions = new Map<string, Session>();

  constructor(
    private readonly host: PtyHost,
    private readonly deliver: (ownerId: number, event: KubeStreamEvent) => void,
    private readonly shellFn: typeof chooseShell = chooseShell,
    private readonly existsFn: (p: string) => boolean = existsSync
  ) {}

  /**
   * Opens a new terminal. Returns the streamId once the worker has confirmed the spawn.
   * Rejects with the worker's error message if the pty cannot start.
   */
  open(
    ownerId: number,
    clusterId: string,
    clusterName: string,
    kubeconfig: string,
    opts: { cols: number; rows: number; extraPath?: string }
  ): Promise<string> {
    const count = [...this.sessions.values()].filter(s => s.ownerId === ownerId).length;
    if (count >= MAX_TERMINALS_PER_WINDOW) {
      return Promise.reject(new Error('Too many terminals are open. Close one first.'));
    }

    const streamId = randomUUID();
    let kept: { dir: string; file: string; remove(): void };
    try {
      kept = writePrivateKubeconfig(kubeconfig);
    } catch (err) {
      return Promise.reject(err);
    }

    const file = this.shellFn(process.platform, process.env, this.existsFn);
    const env = this.buildEnv(kept.file, clusterName, opts.extraPath);

    return new Promise<string>((resolve, reject) => {
      const session: Session = {
        ownerId,
        clusterId,
        kubeconfDir: kept,
        pendingData: [],
        flushTimer: undefined,
        failOpen: reject
      };
      // Known from the start, so a window that closes or a cluster that is removed while the shell is still starting
      // takes it down too (the kill is queued behind the spawn, so the worker starts it and then ends it).
      this.sessions.set(streamId, session);

      try {
        this.host.spawn(
          {
            type: 'spawn',
            id: streamId,
            file,
            args: [],
            cwd: homedir(),
            env,
            cols: clampTerminalSize(opts.cols),
            rows: clampTerminalSize(opts.rows)
          },
          (msg: PtyWorkerMessage) => {
            switch (msg.type) {
              case 'spawned':
                session.failOpen = undefined;
                resolve(streamId);
                break;

              case 'error':
                session.failOpen = undefined; // the worker's own message is the one to show
                this.cleanup(streamId, session);
                reject(new Error(msg.message));
                break;

              case 'data':
                session.pendingData.push(msg.data);
                // One flush a little later gathers what arrives meanwhile; an idle terminal wakes nothing.
                session.flushTimer ??= setTimeout(() => {
                  session.flushTimer = undefined;
                  this.flush(streamId);
                }, FLUSH_INTERVAL_MS);
                break;

              case 'exit': {
                // Flush buffered output before the end frame.
                this.flushNow(streamId, session, clusterId);
                const isCrash = msg.exitCode === -1 || msg.signal === 'worker-crashed';
                const exitEvent: KubeStreamEvent = {
                  id: clusterId,
                  streamId,
                  kind: 'end',
                  exitCode: msg.exitCode,
                  ...(isCrash ? { reason: 'The terminal process crashed' } : {})
                };
                this.deliver(ownerId, exitEvent);
                this.cleanup(streamId, session);
                break;
              }
            }
          }
        );
      } catch (err) {
        // The host could not even be asked: nothing will answer, so the session and its kubeconfig go now.
        session.failOpen = undefined;
        this.cleanup(streamId, session);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  /** True when streamId exists (or belongs to ownerId if provided). */
  owns(streamId: string): boolean;
  owns(ownerId: number, streamId: string): boolean;
  owns(first: number | string, second?: string): boolean {
    if (typeof first === 'string') {
      return this.sessions.has(first);
    }
    return second !== undefined && this.sessions.get(second)?.ownerId === first;
  }

  /** True when `streamId` is a terminal of cluster `clusterId`: a call that names another cluster does not reach it. */
  ownsFor(clusterId: string, streamId: string): boolean {
    return this.sessions.get(streamId)?.clusterId === clusterId;
  }

  write(ownerId: number, streamId: string, data: string): void {
    if (!this.owns(ownerId, streamId)) return;
    // Cut oversized writes silently.
    const safe = data.length > MAX_WRITE_BYTES ? data.slice(0, MAX_WRITE_BYTES) : data;
    this.host.send({ type: 'write', id: streamId, data: safe });
  }

  resize(ownerId: number, streamId: string, cols: number, rows: number): void {
    if (!this.owns(ownerId, streamId)) return;
    this.host.send({
      type: 'resize',
      id: streamId,
      cols: clampTerminalSize(cols),
      rows: clampTerminalSize(rows)
    });
  }

  stop(ownerId: number, streamId: string): void {
    const session = this.sessions.get(streamId);
    if (!session || session.ownerId !== ownerId) return;
    this.host.send({ type: 'kill', id: streamId });
    this.cleanup(streamId, session);
  }

  /** Called when the owning window is closed; kills all its terminals. */
  dropOwner(ownerId: number): void {
    for (const [streamId, session] of [...this.sessions]) {
      if (session.ownerId === ownerId) {
        this.host.send({ type: 'kill', id: streamId });
        this.cleanup(streamId, session);
      }
    }
  }

  /** Called when a cluster is disconnected; kills all terminals for that cluster. */
  closeForCluster(clusterId: string): void {
    for (const [streamId, session] of [...this.sessions]) {
      if (session.clusterId === clusterId) {
        this.host.send({ type: 'kill', id: streamId });
        this.cleanup(streamId, session);
      }
    }
  }

  /** Shuts down every terminal; called on app quit. */
  closeAll(): void {
    for (const [streamId, session] of [...this.sessions]) {
      this.host.send({ type: 'kill', id: streamId });
      this.cleanup(streamId, session);
    }
    this.host.kill();
  }

  // ── helpers ──

  /** Build the shell environment: base + KUBECONFIG + terminal vars + extraPath prefix. */
  private buildEnv(
    kubeconfigFile: string,
    clusterName: string,
    extraPath?: string
  ): Record<string, string> {
    const base = baseEnvironment() as Record<string, string>;
    const env: Record<string, string> = {
      ...base,
      KUBECONFIG: kubeconfigFile,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      DARANG_KUBE_CLUSTER: clusterName
    };
    if (extraPath) {
      const sep = process.platform === 'win32' ? ';' : ':';
      // Windows names it `Path`: put ours in front of that one, and leave a single variable behind.
      const key = Object.keys(env).find(k => k.toLowerCase() === 'path') ?? 'PATH';
      const existing = env[key] ?? '';
      delete env[key];
      env.PATH = `${extraPath}${sep}${existing}`;
    }
    return env;
  }

  /** Deliver buffered data in one frame, if any. */
  private flush(streamId: string): void {
    const session = this.sessions.get(streamId);
    if (!session) return;
    this.flushNow(streamId, session, session.clusterId);
  }

  private flushNow(streamId: string, session: Session, clusterId: string): void {
    if (session.pendingData.length === 0) return;
    const data = session.pendingData.join('');
    session.pendingData = [];
    this.deliver(session.ownerId, { id: clusterId, streamId, kind: 'data', data });
    this.host.send({ type: 'resume', id: streamId });
  }

  private cleanup(streamId: string, session: Session): void {
    const failOpen = session.failOpen;
    session.failOpen = undefined;
    failOpen?.(new Error('The terminal was closed before it started.'));
    if (session.flushTimer !== undefined) {
      clearTimeout(session.flushTimer);
      session.flushTimer = undefined;
    }
    try {
      session.kubeconfDir.remove();
    } catch {
      // sweep will clean up on next start
    }
    this.sessions.delete(streamId);
    this.host.removeListener(streamId);
  }
}
