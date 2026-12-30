// ──────────────────────────────────────────────
// The assistant's headless view of one saved SSH host.
//
// Run a command, list / stat / read remote files, take one monitor sample. It logs in the way a
// database tunnel does (extensions/ssh/main/dbTunnel.ts): saved credentials only, a host key that is
// already trusted, nothing asked of anyone. What it cannot do that way fails with `needs-user`.
//
// No policy here. Whether a command may run, whether a path may be read, and whether the user must
// approve first are decided by the caller (shared/ai/policy). This module bounds and cleans what
// comes back: every byte of text passes through `redactSecrets`, and every size is capped.
// ──────────────────────────────────────────────

import type {
  FileEntry,
  SshAgentErrorCode,
  SshAgentExecResult,
  SshAgentListResult,
  SshAgentMonitorResult,
  SshAgentOutcome,
  SshAgentRequest,
  SshAgentStatResult,
  SshHostConfig
} from '@ext/ssh/shared/types';
import type { DbEnvironment } from '@shared/types/connection.types';
import {
  clampOr,
  redactSecrets,
  type CreateRemoteAccessResult,
  type RemoteAccessFailure
} from '@host/main/aiTools';

/** Output kept per stream by `exec`, unless the caller asks for less or more (up to the maximum). */
export const EXEC_DEFAULT_MAX_BYTES = 64 * 1024;
export const EXEC_MAX_BYTES = 256 * 1024;
export const READ_DEFAULT_MAX_BYTES = 64 * 1024;
export const READ_MAX_BYTES = 256 * 1024;
/** Entries a listing shows; the rest is counted. */
export const LIST_MAX_ENTRIES = 500;
export const EXEC_DEFAULT_TIMEOUT_MS = 30_000;
export const EXEC_MAX_TIMEOUT_MS = 120_000;
/** The session closes after this long without a call (the turn is over or stalled). */
export const ACCESS_IDLE_MS = 60_000;

export type SshAccessFailure = RemoteAccessFailure;

export type SshAccessErrorCode = SshAgentErrorCode | 'invalid' | 'needs-user' | 'unreachable';

/** A call on the host failed; `code` says how, `message` is fit to show a user or a model. */
export class SshAccessError extends Error {
  constructor(
    readonly code: SshAccessErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'SshAccessError';
  }
}

export interface SshExecOutput {
  stdout: string;
  stderr: string;
  /** Null when killed by a signal, timed out or aborted. */
  exitCode: number | null;
  signal?: string;
  timedOut: boolean;
  aborted: boolean;
  /** More output than the cap: the rest was dropped. Per stream. */
  truncated: { stdout: boolean; stderr: boolean };
  /** What the command wrote, per stream, before the cap. */
  bytes: { stdout: number; stderr: number };
}

export interface SshListing {
  path: string;
  entries: FileEntry[];
  /** Entries in the folder. */
  total: number;
  /** Entries not in `entries` (past the cap). */
  more: number;
}

export interface SshFileText {
  path: string;
  content: string;
  bytesRead: number;
  /** The file goes on past `bytesRead`. */
  truncated: boolean;
}

export interface SshAccess {
  readonly hostId: string;
  readonly name: string;
  readonly environment?: DbEnvironment;
  exec(
    command: string,
    opts?: { timeoutMs?: number; maxBytes?: number; signal?: AbortSignal }
  ): Promise<SshExecOutput>;
  list(path: string): Promise<SshListing>;
  stat(path: string): Promise<SshAgentStatResult>;
  read(path: string, opts?: { maxBytes?: number }): Promise<SshFileText>;
  /**
   * One health reading. `commands: false` leaves the process command lines out altogether (a command line is content:
   * the default keeps them, redacted).
   */
  monitor(opts?: { commands?: boolean }): Promise<SshAgentMonitorResult>;
  /** End the session. Safe to call twice; later calls fail with `closed`. */
  close(): void;
}

export type CreateSshAccessResult = CreateRemoteAccessResult<SshAccess>;

declare module '@host/main/ai' {
  interface RemoteAccessMap {
    ssh: SshAccess;
  }
}

/** The seams to the main process; the defaults reach the real ones. */
export interface SshAccessDeps {
  /** The saved host, decrypted, jump chain resolved. Throws `SshHostLoadError` for locked / missing. */
  loadHost(hostId: string): Promise<SshHostConfig>;
  /** Open a headless session and wait for it. Rejects with `SshAgentOpenError`. */
  openSession(config: SshHostConfig): Promise<string>;
  request(
    sessionId: string,
    request: SshAgentRequest,
    signal?: AbortSignal
  ): Promise<SshAgentOutcome>;
  closeSession(sessionId: string): void;
  idleMs?: number;
}

// The real main-process pieces are imported on first use: they pull in Electron, which a unit
// test (and any module that only wants the types) must not load.
const defaultDeps: SshAccessDeps = {
  async loadHost(hostId) {
    return (await import('../handlers')).loadHost(hostId);
  },
  async openSession(config) {
    return (await import('../SshSessionManager')).sshSessionManager.openAgentSession(config);
  },
  async request(sessionId, request, signal) {
    return (await import('../SshSessionManager')).sshSessionManager.agentRequest(
      sessionId,
      request,
      signal
    );
  },
  closeSession(sessionId) {
    void import('../SshSessionManager').then(m => m.sshSessionManager.closeSession(sessionId));
  }
};

/** Typed failure kinds, by the error each seam throws (matched on a `kind` field, never on text). */
function failureOf(err: unknown): { kind: SshAccessFailure; error: string } {
  const e = err as { kind?: unknown; message?: string };
  const message = e?.message || 'Could not reach the host.';
  if (e?.kind === 'locked' || e?.kind === 'not-found' || e?.kind === 'needs-user') {
    return { kind: e.kind, error: message };
  }
  return { kind: 'unreachable', error: message };
}

/**
 * The assistant's access to a saved host. Resolves `ok: false` — never throws — with the reason:
 * `not-found` (no such host) or `locked` (the master key cannot open it).
 *
 * Nothing is dialled yet: whether a command may run is asked with the saved name and tag of the host, and a refused one
 * must not reach it. The first call connects, and fails with `needs-user` (an untrusted or changed host key, a password
 * or passphrase that is not saved, a one-time code: connect the host once in Darang) or `unreachable`.
 */
export async function createSshAccess(
  hostId: string,
  deps: SshAccessDeps = defaultDeps
): Promise<CreateSshAccessResult> {
  let config: SshHostConfig;
  try {
    config = await deps.loadHost(hostId);
  } catch (err) {
    const failure = failureOf(err);
    // A host that failed to load for any other reason is not "unreachable": say it was not loaded.
    return failure.kind === 'unreachable'
      ? { ok: false, kind: 'unreachable', error: `Could not load the host: ${failure.error}` }
      : { ok: false, ...failure };
  }
  if (config.decryptionRequired) {
    return {
      ok: false,
      kind: 'locked',
      error: `${config.name} is locked: unlock your master secret key in Darang first.`
    };
  }

  return { ok: true, access: new Access(config, deps) };
}

class Access implements SshAccess {
  readonly hostId: string;
  readonly name: string;
  readonly environment?: DbEnvironment;
  private sessionId: string | null = null;
  private opening: Promise<string> | null = null;
  private closed = false;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly config: SshHostConfig,
    private readonly deps: SshAccessDeps
  ) {
    this.hostId = config.id;
    this.name = config.name;
    this.environment = config.environment;
  }

  async exec(
    command: string,
    opts: { timeoutMs?: number; maxBytes?: number; signal?: AbortSignal } = {}
  ): Promise<SshExecOutput> {
    // Defence in depth only: whether to run it is the caller's decision, long before this.
    if (typeof command !== 'string' || command.trim() === '') {
      throw new SshAccessError('invalid', 'The command is empty.');
    }
    if (command.includes('\0')) {
      throw new SshAccessError('invalid', 'The command contains a NUL character.');
    }
    const result = (await this.call(
      {
        op: 'exec',
        command,
        timeoutMs: clampOr(opts.timeoutMs, EXEC_DEFAULT_TIMEOUT_MS, 1_000, EXEC_MAX_TIMEOUT_MS),
        maxBytes: clampOr(opts.maxBytes, EXEC_DEFAULT_MAX_BYTES, 1, EXEC_MAX_BYTES)
      },
      opts.signal
    )) as SshAgentExecResult;
    return {
      ...result,
      stdout: redactSecrets(result.stdout),
      stderr: redactSecrets(result.stderr)
    };
  }

  async list(path: string): Promise<SshListing> {
    const result = (await this.call({
      op: 'list',
      path: this.checkPath(path),
      maxEntries: LIST_MAX_ENTRIES
    })) as SshAgentListResult;
    const entries = result.entries.slice(0, LIST_MAX_ENTRIES).map(e => ({
      ...e,
      name: redactSecrets(e.name),
      owner: redactSecrets(e.owner)
    }));
    return {
      path: result.path,
      entries,
      total: result.total,
      more: Math.max(0, result.total - entries.length)
    };
  }

  async stat(path: string): Promise<SshAgentStatResult> {
    return (await this.call({ op: 'stat', path: this.checkPath(path) })) as SshAgentStatResult;
  }

  async read(path: string, opts: { maxBytes?: number } = {}): Promise<SshFileText> {
    const result = (await this.call({
      op: 'read',
      path: this.checkPath(path),
      maxBytes: clampOr(opts.maxBytes, READ_DEFAULT_MAX_BYTES, 1, READ_MAX_BYTES)
    })) as SshFileText;
    return { ...result, content: redactSecrets(result.content) };
  }

  async monitor(opts: { commands?: boolean } = {}): Promise<SshAgentMonitorResult> {
    const result = (await this.call({ op: 'monitor' })) as SshAgentMonitorResult;
    if (result.unsupported) return result;
    return {
      ...result,
      sample: {
        ...result.sample,
        // A process list is command lines, and command lines carry secrets.
        processes: result.sample.processes.map(p => ({
          ...p,
          command: opts.commands === false ? '' : redactSecrets(p.command),
          user: redactSecrets(p.user)
        }))
      }
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearIdle();
    this.dropSession(true);
  }

  // ── plumbing ───────────────────────────────────

  private checkPath(path: string): string {
    if (typeof path !== 'string' || path.trim() === '') {
      throw new SshAccessError('invalid', 'The path is empty.');
    }
    if (path.includes('\0'))
      throw new SshAccessError('invalid', 'The path contains a NUL character.');
    return path;
  }

  private async call(
    request: SshAgentRequest,
    signal?: AbortSignal
  ): Promise<Extract<SshAgentOutcome, { ok: true }>['result']> {
    if (this.closed) throw new SshAccessError('closed', 'The SSH session was closed.');
    this.clearIdle();
    try {
      const sessionId = await this.ensureSession();
      const outcome = await this.deps.request(sessionId, request, signal);
      if (!outcome.ok) {
        // The session is gone (idle, or the connection dropped): the next call opens a new one.
        if (outcome.code === 'closed' && this.sessionId === sessionId) this.dropSession(false);
        throw new SshAccessError(outcome.code, redactSecrets(outcome.error));
      }
      return outcome.result;
    } finally {
      this.touch();
    }
  }

  /**
   * The live session, opened by the first call and again if the worker closed it meanwhile (idle, dropped connection). A
   * host that could not be reached is not dialled again for every later call of the turn.
   */
  private async ensureSession(): Promise<string> {
    if (this.sessionId) return this.sessionId;
    this.opening ??= this.deps.openSession(this.config).then(
      id => {
        this.opening = null;
        if (this.closed) {
          this.deps.closeSession(id);
          throw new SshAccessError('closed', 'The SSH session was closed.');
        }
        this.sessionId = id;
        return id;
      },
      err => {
        const failure = failureOf(err);
        throw new SshAccessError(
          failure.kind === 'needs-user' ? 'needs-user' : 'unreachable',
          failure.error
        );
      }
    );
    return this.opening;
  }

  private dropSession(close: boolean): void {
    const id = this.sessionId;
    this.sessionId = null;
    if (id && close) this.deps.closeSession(id);
  }

  private touch(): void {
    this.clearIdle();
    if (this.closed) return;
    const idleMs = this.deps.idleMs ?? ACCESS_IDLE_MS;
    if (idleMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      this.dropSession(true);
    }, idleMs);
    this.idleTimer.unref?.();
  }

  private clearIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }
}
