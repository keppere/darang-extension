// ──────────────────────────────────────────────
// What the assistant can do on a host, as plain functions over an ssh2 client or an SFTP channel.
//
// Every function takes its caps from the caller and enforces them here, where the bytes arrive:
// output is cut while it streams (a `yes` or a `cat /dev/zero` must not fill the worker's memory),
// a read stops after `maxBytes + 1`, a listing keeps the first N names. No policy lives here —
// whether a command or a path may be touched is decided by the caller.
// ──────────────────────────────────────────────

import { StringDecoder } from 'string_decoder';
import type { Client, ClientChannel } from 'ssh2';
import type {
  SshAgentErrorCode,
  SshAgentExecResult,
  SshAgentListResult,
  SshAgentMonitorResult,
  SshAgentReadResult,
  SshAgentStatResult,
  SshMonitorInfo
} from '@ext/ssh/shared/types';
import { channelError } from '@ext/ssh/shared/channelError';
import { MonitorParser } from '../monitor/MonitorParser';
import { monitorScript } from '../monitor/monitorScript';
import { kindOf, type RemoteFs } from '../sftp/remoteFs';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/main/log';

const log = rootLog.child('ssh-agent');

/** A failed request, with the code the assistant's tool reports. */
export class AgentOpError extends Error {
  constructor(
    readonly code: SshAgentErrorCode,
    message: string
  ) {
    super(message);
  }
}

/** sftp-server's status codes (SSH_FX_*). */
const NO_SUCH_FILE = 2;
const PERMISSION_DENIED = 3;

/** An ssh2/SFTP error as an {@link AgentOpError}; `what` names the path or action. */
export function sftpError(err: unknown, what: string): AgentOpError {
  if (err instanceof AgentOpError) return err;
  const e = err as { code?: unknown; message?: string };
  if (e.code === NO_SUCH_FILE || e.code === 'ENOENT') {
    return new AgentOpError('not-found', `${what}: no such file or directory.`);
  }
  if (e.code === PERMISSION_DENIED || e.code === 'EACCES') {
    return new AgentOpError('permission-denied', `${what}: permission denied.`);
  }
  return new AgentOpError('failed', `${what}: ${e.message || 'the SFTP request failed.'}`);
}

// ── exec ───────────────────────────────────────

export interface ExecLimits {
  timeoutMs: number;
  /** Per stream; output past it is counted and dropped. */
  maxBytes: number;
}

/** A stream's output, cut at a byte cap and decoded without splitting a character. */
class Capture {
  private readonly chunks: Buffer[] = [];
  private kept = 0;
  total = 0;
  truncated = false;

  constructor(private readonly max: number) {}

  push(chunk: Buffer): void {
    this.total += chunk.length;
    const room = this.max - this.kept;
    if (room <= 0) {
      this.truncated = true;
      return;
    }
    if (chunk.length > room) {
      this.truncated = true;
      this.chunks.push(chunk.subarray(0, room));
      this.kept += room;
    } else {
      this.chunks.push(chunk);
      this.kept += chunk.length;
    }
  }

  text(): string {
    const decoder = new StringDecoder('utf8');
    const text = decoder.write(Buffer.concat(this.chunks));
    // A cut can leave half a character: `write` holds it back, which is right. A complete output
    // flushes whatever invalid bytes are left as U+FFFD.
    return this.truncated ? text : text + decoder.end();
  }
}

/**
 * Run one command on an exec channel: no pty, no stdin, no environment. Resolves with whatever
 * the command produced, and never waits for a command that outlives `timeoutMs` or `signal`: the
 * channel is signalled (KILL) and closed, and the result says `timedOut` / `aborted`.
 */
export function runExec(
  client: Pick<Client, 'exec'>,
  command: string,
  limits: ExecLimits,
  signal?: AbortSignal
): Promise<SshAgentExecResult> {
  const stdout = new Capture(limits.maxBytes);
  const stderr = new Capture(limits.maxBytes);
  const result = (
    extra: Pick<SshAgentExecResult, 'exitCode' | 'timedOut' | 'aborted'> & { signal?: string }
  ): SshAgentExecResult => ({
    stdout: stdout.text(),
    stderr: stderr.text(),
    ...extra,
    truncated: { stdout: stdout.truncated, stderr: stderr.truncated },
    bytes: { stdout: stdout.total, stderr: stderr.total }
  });

  if (signal?.aborted) {
    return Promise.resolve(result({ exitCode: null, timedOut: false, aborted: true }));
  }

  return new Promise((resolve, reject) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined = undefined;
    let channel: ClientChannel | undefined;
    let exit: { code: number | null; signal?: string } | undefined;

    const finish = (value: SshAgentExecResult) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(value);
    };
    const kill = () => {
      try {
        channel?.signal('KILL');
      } catch {
        // Servers that ignore signals just see the channel close.
      }
      try {
        channel?.close();
      } catch {
        // Already gone with the connection.
      }
    };
    const onAbort = () => {
      kill();
      finish(result({ exitCode: null, timedOut: false, aborted: true }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    timer = setTimeout(() => {
      kill();
      finish(result({ exitCode: null, timedOut: true, aborted: false }));
    }, limits.timeoutMs);

    const fail = (err: Error) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(new AgentOpError('failed', channelError('a command channel', err)));
    };

    try {
      client.exec(command, (err, stream) => {
        if (err) return fail(err);
        if (done) {
          // Timed out or aborted while the channel was still opening.
          try {
            stream.close();
          } catch {
            // Already gone.
          }
          return;
        }
        channel = stream;
        stream.on('data', (chunk: Buffer) => stdout.push(chunk));
        stream.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
        stream.on('exit', (code: number | null, sig?: string) => {
          exit = { code: code ?? null, signal: sig || undefined };
        });
        stream.on('error', (e: Error) => fail(e));
        stream.on('close', (code?: number | null, sig?: string) => {
          const exitCode = code ?? exit?.code ?? null;
          const signalName = sig || exit?.signal || undefined;
          finish(result({ exitCode, signal: signalName, timedOut: false, aborted: false }));
        });
      });
    } catch (err) {
      fail(err as Error);
    }
  });
}

// ── SFTP ───────────────────────────────────────

export async function listFolder(
  remote: RemoteFs,
  path: string,
  maxEntries: number
): Promise<SshAgentListResult> {
  try {
    const listing = await remote.list(path, maxEntries);
    return {
      path,
      entries: listing.entries,
      total: listing.total ?? listing.entries.length,
      overLimit: listing.truncated
    };
  } catch (err) {
    // readdir on a file answers a bare "Failure"; say what it is.
    const asError = sftpError(err, path);
    if (asError.code === 'failed') {
      const st = await bestEffort(remote.stat(path), 'stat the path of a failed listing', log);
      if (st && kindOf(st.mode) !== 'dir') {
        throw new AgentOpError('failed', `${path} is not a folder.`);
      }
    }
    throw asError;
  }
}

export async function statPath(remote: RemoteFs, path: string): Promise<SshAgentStatResult> {
  let st;
  try {
    st = await remote.lstatOrNull(path);
  } catch (err) {
    throw sftpError(err, path);
  }
  if (!st) return { exists: false, path };
  const kind = kindOf(st.mode);
  const out: SshAgentStatResult = {
    exists: true,
    path,
    kind,
    size: st.size,
    mtime: st.mtime * 1000,
    mode: st.mode & 0o7777
  };
  if (kind === 'link') {
    out.linkTo = await remote.stat(path).then(
      s => {
        const k = kindOf(s.mode);
        return k === 'link' ? 'other' : k;
      },
      () => null
    );
  }
  return out;
}

/** How long reading one file may take before the request gives up. */
const READ_TIMEOUT_MS = 30_000;

/**
 * The first `maxBytes` of a regular file as text. The target is stat'ed first (links followed),
 * and only a regular file is ever opened: a folder, a device, a fifo or a socket is refused before
 * a byte is requested. A NUL byte means binary content, which is refused rather than sent to a
 * model.
 */
export async function readTextFile(
  remote: RemoteFs,
  path: string,
  maxBytes: number
): Promise<SshAgentReadResult> {
  let st;
  try {
    st = await remote.stat(path);
  } catch (err) {
    throw sftpError(err, path);
  }
  const kind = kindOf(st.mode);
  if (kind === 'dir') {
    throw new AgentOpError('is-directory', `${path} is a folder; list it instead.`);
  }
  if (kind !== 'file') {
    throw new AgentOpError(
      'special-file',
      `${path} is not a regular file (a device, pipe or socket); it was not opened.`
    );
  }

  // One byte past the cap tells "exactly maxBytes" from "more".
  const bytes = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined = undefined;
    const stream = remote.sftp.createReadStream(path, { start: 0, end: maxBytes });
    const settle = (fn: () => void) => {
      if (timer) clearTimeout(timer);
      fn();
    };
    timer = setTimeout(() => {
      stream.destroy();
      reject(new AgentOpError('failed', `${path}: reading timed out.`));
    }, READ_TIMEOUT_MS);
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.on('error', (err: Error) => settle(() => reject(sftpError(err, path))));
    stream.on('end', () => settle(() => resolve(Buffer.concat(chunks))));
  });

  const truncated = bytes.length > maxBytes;
  const body = truncated ? bytes.subarray(0, maxBytes) : bytes;
  if (body.includes(0)) {
    throw new AgentOpError(
      'binary',
      `${path} looks like a binary file (it contains NUL bytes), so it was not read.`
    );
  }
  const decoder = new StringDecoder('utf8');
  const content = decoder.write(body) + (truncated ? '' : decoder.end());
  return { path, content, bytesRead: body.length, truncated };
}

// ── monitor ────────────────────────────────────

const MONITOR_TIMEOUT_MS = 20_000;

/**
 * One reading of the host's resources: the Monitor's own script, run until it has produced a
 * sample with rates (the first only primes the parser), then closed. Linux only.
 */
export function sampleMonitor(
  client: Pick<Client, 'exec'>,
  signal?: AbortSignal
): Promise<SshAgentMonitorResult> {
  return new Promise((resolve, reject) => {
    let done = false;
    let channel: ClientChannel | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined = undefined;

    const end = (action: () => void) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      try {
        channel?.close();
      } catch {
        // Already gone.
      }
      action();
    };
    const onAbort = () => end(() => reject(new AgentOpError('closed', 'The request was stopped.')));
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(
      () => end(() => reject(new AgentOpError('failed', 'The monitor sample timed out.'))),
      MONITOR_TIMEOUT_MS
    );

    try {
      client.exec('sh -s', (err, stream) => {
        if (err)
          return end(() => reject(new AgentOpError('failed', channelError('the monitor', err))));
        channel = stream;
        if (done) {
          // Stopped while the channel was opening.
          try {
            stream.close();
          } catch {
            // Already gone.
          }
          return;
        }
        const parser = new MonitorParser();
        const decoder = new StringDecoder('utf8');
        let info: SshMonitorInfo | undefined;
        let lastError = '';
        stream.on('data', (chunk: Buffer) => {
          for (const event of parser.push(decoder.write(chunk))) {
            if (event.kind === 'unsupported') {
              end(() =>
                resolve({ unsupported: true, message: 'The monitor supports Linux servers.' })
              );
              return;
            }
            if (event.kind === 'info') info = event.info;
            else if (info) {
              const reading = { unsupported: false as const, info, sample: event.sample };
              end(() => resolve(reading));
              return;
            }
          }
        });
        stream.stderr.on('data', (chunk: Buffer) => {
          lastError = chunk.toString('utf8').trim().split('\n').pop() ?? lastError;
        });
        stream.on('error', (e: Error) => end(() => reject(sftpError(e, 'monitor'))));
        stream.on('close', () =>
          end(() =>
            reject(
              new AgentOpError(
                'failed',
                `The server did not run the monitor's commands${lastError ? `: ${lastError}` : '.'}`
              )
            )
          )
        );
        stream.end(monitorScript(1));
      });
    } catch (err) {
      end(() => reject(sftpError(err, 'monitor')));
    }
  });
}
