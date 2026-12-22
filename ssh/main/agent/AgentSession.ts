import type { Client, SFTPWrapper } from 'ssh2';
import type {
  SshAgentErrorCode,
  SshAgentOpenOutcome,
  SshAgentOutcome,
  SshAgentRequest,
  SshAgentResults,
  SshHostConfig,
  SshPortMessage,
  SshPrompt,
  SshPromptAnswer,
  SshSessionStatus
} from '@ext/ssh/shared/types';
import { SessionBase, type OpenContext } from '../SessionBase';
import { channelError } from '@ext/ssh/shared/channelError';
import { remoteResolve } from '../sftp/paths';
import { RemoteFs } from '../sftp/remoteFs';
import {
  AgentOpError,
  listFolder,
  readTextFile,
  runExec,
  sampleMonitor,
  sftpError,
  statPath
} from './agentOps';

/** A session nobody uses for this long closes itself; the assistant's turn ended or its owner died. */
export const AGENT_IDLE_MS = 5 * 60_000;

/** Why a prompt cannot be answered here, in words for the assistant and the user. */
export function needsUserMessage(prompt: SshPrompt): string {
  const next = 'Connect this host once in Darang first (open a terminal to it), then try again.';
  switch (prompt.kind) {
    case 'hostkey-unknown':
      return `${prompt.host}'s host key is not trusted on this device yet. ${next}`;
    case 'hostkey-mismatch':
      return (
        `${prompt.host}'s host key has changed, so the connection was refused. ` +
        'Check it in Darang before trusting it again.'
      );
    case 'password':
      return `${prompt.host} needs a password that is not saved in Darang (or the saved one was refused). ${next}`;
    case 'passphrase':
      return `The key for this host needs a passphrase that is not saved in Darang. ${next}`;
    case 'keyboard-interactive':
      return `${prompt.host} asks for a code or an answer only you can give. ${next}`;
  }
}

/**
 * The assistant's session on a host: no renderer, no port, no questions. It rides the host's one
 * login (a terminal tab already open is reused, an idle host is dialled), opens an exec or SFTP
 * channel per request, and answers each with a bounded, typed outcome.
 *
 * It is headless, so the connection never asks it anything: a host key that is not trusted, a
 * password that is not saved, a one-time code all fail the open with `needs-user`
 * (see {@link SessionBase.refuse}).
 */
export class AgentSession extends SessionBase {
  private client: Client | null = null;
  private ctx: OpenContext | null = null;
  private remote: Promise<{ fs: RemoteFs; home: string }> | null = null;
  private refusal: string | null = null;
  private opened = false;
  private readonly running = new Map<string, AbortController>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    id: string,
    onStatus: (status: SshSessionStatus) => void,
    private readonly onOpened: (outcome: SshAgentOpenOutcome) => void,
    private readonly idleMs: number = AGENT_IDLE_MS
  ) {
    super(id, onStatus);
  }

  override get headless(): boolean {
    return true;
  }

  override refuse(prompt: SshPrompt): void {
    this.refusal ??= needsUserMessage(prompt);
  }

  /** Never reached through the connection (it skips headless sessions); a refusal all the same. */
  override ask(prompt: SshPrompt): Promise<SshPromptAnswer | null> {
    this.refuse(prompt);
    return Promise.resolve(null);
  }

  override setStatus(status: SshSessionStatus): void {
    let next = status;
    if ((status.state === 'error' || status.state === 'closed') && this.refusal && !this.opened) {
      next = { state: 'error', message: this.refusal };
    }
    super.setStatus(next);

    if (next.state === 'ready' && !this.opened) {
      this.opened = true;
      this.touch();
      this.onOpened({ ok: true });
    } else if (next.state === 'error' && !this.opened) {
      this.opened = true;
      this.onOpened({
        ok: false,
        kind: this.refusal ? 'needs-user' : 'unreachable',
        error: next.message
      });
    } else if (next.state === 'closed' && !this.opened) {
      this.opened = true;
      this.onOpened({
        ok: false,
        kind: 'unreachable',
        error: next.reason ?? 'The connection closed during login.'
      });
    } else if (next.state === 'closed' || next.state === 'error') {
      this.abortAll();
    }
  }

  open(client: Client, _config: SshHostConfig, ctx: OpenContext): void {
    this.client = client;
    this.ctx = ctx;
    this.setStatus({ state: 'ready' });
  }

  /** Run one request. Never rejects: the outcome says what went wrong. */
  async request(requestId: string, request: SshAgentRequest): Promise<SshAgentOutcome> {
    const client = this.client;
    if (!client || !this.opened || this.status.state !== 'ready') {
      return { ok: false, code: 'closed', error: 'This SSH session has ended.' };
    }
    const controller = new AbortController();
    this.running.set(requestId, controller);
    this.touch();
    try {
      const work = this.run(client, request, controller.signal);
      // exec and monitor stop themselves (and say what they had); SFTP calls can only be walked away from.
      const result =
        request.op === 'exec' || request.op === 'monitor'
          ? await work
          : await this.race(controller.signal, work);
      return { ok: true, result };
    } catch (err) {
      const e = err as AgentOpError;
      const code: SshAgentErrorCode = e instanceof AgentOpError ? e.code : 'failed';
      return { ok: false, code, error: e.message || 'The request failed.' };
    } finally {
      this.running.delete(requestId);
      this.touch();
    }
  }

  abort(requestId: string): void {
    this.running.get(requestId)?.abort();
  }

  private abortAll(): void {
    for (const controller of this.running.values()) controller.abort();
  }

  private run(
    client: Client,
    request: SshAgentRequest,
    signal: AbortSignal
  ): Promise<SshAgentResults[keyof SshAgentResults]> {
    switch (request?.op) {
      case 'exec':
        return runExec(
          client,
          request.command,
          { timeoutMs: request.timeoutMs, maxBytes: request.maxBytes },
          signal
        );
      case 'monitor':
        return sampleMonitor(client, signal);
      case 'list':
        return this.withFs(client, (fs, home) =>
          listFolder(fs, remoteResolve(home, request.path), request.maxEntries)
        );
      case 'stat':
        return this.withFs(client, (fs, home) => statPath(fs, remoteResolve(home, request.path)));
      case 'read':
        return this.withFs(client, (fs, home) =>
          readTextFile(fs, remoteResolve(home, request.path), request.maxBytes)
        );
      default:
        return Promise.reject(new AgentOpError('failed', 'Unknown request.'));
    }
  }

  /** The SFTP channel, opened on first use and kept for the session. */
  private async withFs<T>(
    client: Client,
    fn: (fs: RemoteFs, home: string) => Promise<T>
  ): Promise<T> {
    this.remote ??= new Promise((resolve, reject) => {
      client.sftp((err: Error | undefined, sftp: SFTPWrapper) => {
        if (err) return reject(new AgentOpError('failed', channelError('SFTP', err)));
        const fs = new RemoteFs(sftp);
        sftp.on('close', () => {
          this.remote = null;
        });
        fs.realpath('.').then(
          home => resolve({ fs, home }),
          (e: Error) => {
            sftp.end();
            reject(sftpError(e, 'the home folder'));
          }
        );
      });
    });
    const pending = this.remote;
    try {
      const { fs, home } = await pending;
      return await fn(fs, home);
    } catch (err) {
      // A channel that failed to open is tried again by the next request.
      if (this.remote === pending && err instanceof AgentOpError && err.code === 'failed') {
        void pending.then(
          () => {},
          () => {
            if (this.remote === pending) this.remote = null;
          }
        );
      }
      throw err;
    }
  }

  /** Settle with the work, or as soon as the request is aborted. */
  private race<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
    if (signal.aborted)
      return Promise.reject(new AgentOpError('closed', 'The request was stopped.'));
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(new AgentOpError('closed', 'The request was stopped.'));
      signal.addEventListener('abort', onAbort, { once: true });
      work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    });
  }

  /** Restart the idle clock; it runs only while no request is in flight. */
  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (this.running.size > 0 || this.idleMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.running.size > 0 || !this.ctx?.isOpen()) return;
      this.setStatus({ state: 'closed', reason: 'The session was idle.' });
      this.ctx.remove();
    }, this.idleMs);
  }

  protected closeChannel(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.abortAll();
    const remote = this.remote;
    this.remote = null;
    void remote?.then(
      ({ fs }) => fs.sftp.end(),
      () => {}
    );
  }

  /** Nothing arrives on a port: there is none. */
  protected handle(_message: SshPortMessage): void {}
}
