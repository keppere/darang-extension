import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { Writable, Readable } from 'node:stream';
import { Exec, type KubeConfig } from '@kubernetes/client-node';
import type { KubeExecOptions, KubeLogOptions, KubePodRef } from '@ext/kubernetes/shared/types';
import { KubeApiError } from './errors';
import { apiError, type KubeHttp } from './http';
import { errorMessage } from '@shared/utils/errors';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/main/log';

const log = rootLog.child('kube-streams');

/** What a stream tells its owner. */
export type StreamSignal =
  | { kind: 'data'; data: string; channel?: 'stdout' | 'stderr' }
  | { kind: 'end'; reason?: string; exitCode?: number };

export interface StreamHandle {
  /** Resolves when what it ran is over too: a shell in a container has to be hung up. */
  stop(): void | Promise<void>;
  /** Send keystrokes to a shell. A log has no input. */
  write?(data: string): void;
  resize?(cols: number, rows: number): void;
}

export type LogOptions = KubeLogOptions;
export type PodRef = KubePodRef;
export type ExecOptions = KubeExecOptions;

/**
 * A pod's log. With `follow` the connection stays open and lines arrive as they are written; without it the
 * log is read to its end and the stream says `end`.
 */
export async function startLogs(
  http: KubeHttp,
  pod: PodRef,
  options: LogOptions,
  onSignal: (signal: StreamSignal) => void
): Promise<StreamHandle> {
  const controller = new AbortController();
  const res = await http.open({
    path: `/api/v1/namespaces/${encodeURIComponent(pod.namespace)}/pods/${encodeURIComponent(pod.name)}/log`,
    query: {
      container: options.container,
      follow: options.follow,
      previous: options.previous || undefined,
      tailLines: options.tailLines,
      timestamps: options.timestamps || undefined,
      sinceSeconds: options.sinceSeconds
    },
    // The log endpoint answers text whatever is asked, but refuses to be asked for text by name.
    accept: 'application/json, */*',
    // A followed log is quiet for as long as the pod is.
    timeoutMs: options.follow ? 24 * 60 * 60 * 1000 : undefined,
    signal: controller.signal
  });
  if ((res.statusCode ?? 0) >= 400) {
    const chunks: Buffer[] = [];
    for await (const chunk of res) chunks.push(chunk as Buffer);
    throw apiError(res.statusCode ?? 0, Buffer.concat(chunks).toString('utf8'));
  }

  const decoder = new StringDecoder('utf8');
  let ended = false;
  const end = (reason?: string) => {
    if (ended) return;
    ended = true;
    const rest = decoder.end();
    if (rest) onSignal({ kind: 'data', data: rest });
    onSignal({ kind: 'end', reason });
  };
  res.on('data', (chunk: Buffer) => {
    const text = decoder.write(chunk);
    if (text) onSignal({ kind: 'data', data: text });
  });
  res.on('end', () => end());
  res.on('error', err => end(controller.signal.aborted ? undefined : err.message));
  res.on('close', () => end());
  return {
    stop: () => {
      ended = true;
      controller.abort();
      res.destroy();
    }
  };
}

/** Looks like a terminal to client-node, so it forwards size changes on the resize channel. */
class TerminalOutput extends Writable {
  columns: number;
  rows: number;
  constructor(
    size: { cols: number; rows: number },
    private readonly onData: (chunk: Buffer) => void
  ) {
    super();
    this.columns = size.cols;
    this.rows = size.rows;
  }
  override _write(chunk: Buffer, _enc: string, done: () => void): void {
    // Raw bytes: a character split across two frames is only whole once both have arrived.
    this.onData(chunk);
    done();
  }
  setSize(cols: number, rows: number): void {
    this.columns = cols;
    this.rows = rows;
    this.emit('resize');
  }
}

/** How long stopping a shell waits for the container to answer. */
const HANG_UP_MS = 2_000;

/** Runs `command` with `id` in its environment, which everything started from it inherits. */
function markedCommand(id: string, command: string[]): string[] {
  return ['sh', '-c', 'export DARANG_SHELL="$0"; exec "$@"', id, ...command];
}

/** Hangs up every process of the shell marked `id`, as closing a terminal does. It needs only `sh` and `cat`. */
function hangUpCommand(id: string): string[] {
  const script =
    'for dir in /proc/[0-9]*; do case "$(cat "$dir/environ" 2>/dev/null)" in ' +
    '*"DARANG_SHELL=$0"*) kill -HUP "${dir#/proc/}" 2>/dev/null;; esac; done; exit 0';
  return ['sh', '-c', script, id];
}

/** The container runtime leaves a command running when its connection closes, so a closed shell is ended in the container. */
async function hangUp(
  config: KubeConfig,
  pod: PodRef,
  container: string,
  id: string
): Promise<void> {
  const { promise: answered, resolve, reject } = Promise.withResolvers<void>();
  const timer = setTimeout(
    () => reject(new KubeApiError('The container did not answer in time.')),
    HANG_UP_MS
  );
  const call = startExecPlain(
    config,
    pod,
    { container, command: hangUpCommand(id), cols: 80, rows: 24, tty: false },
    signal => {
      if (signal.kind === 'end') resolve();
    }
  );
  call.catch(reject);
  try {
    await answered;
  } finally {
    clearTimeout(timer);
    // An answer that comes too late still has a connection to close.
    void call.then(
      handle => handle.stop(),
      () => undefined
    );
  }
}

/**
 * A shell in a container, over the API's WebSocket. Output of both stdout and stderr arrive as one stream (a
 * TTY has only one); the stream ends with the command's exit code when the server reports one.
 */
export async function startExec(
  config: KubeConfig,
  pod: PodRef,
  options: ExecOptions,
  onSignal: (signal: StreamSignal) => void
): Promise<StreamHandle> {
  if (options.tty === false) return startExecPlain(config, pod, options, onSignal);
  const shellId = randomUUID();
  const decoder = new StringDecoder('utf8');
  const stdout = new TerminalOutput({ cols: options.cols, rows: options.rows }, chunk => {
    const data = decoder.write(chunk);
    if (data) onSignal({ kind: 'data', data });
  });
  // `Readable.from([])` would end the input at once; a shell's input stays open until the session does.
  const stdin = new Readable({ read() {} });
  let ended = false;
  const end = (signal: Extract<StreamSignal, { kind: 'end' }>) => {
    if (ended) return;
    ended = true;
    const rest = decoder.end();
    if (rest) onSignal({ kind: 'data', data: rest });
    onSignal(signal);
  };

  let socket: Awaited<ReturnType<Exec['exec']>>;
  try {
    socket = await new Exec(config).exec(
      pod.namespace,
      pod.name,
      options.container,
      markedCommand(shellId, options.command),
      stdout,
      null,
      stdin,
      true,
      status => {
        const failed = status.status === 'Failure';
        const cause = status.details?.causes?.find(c => c.reason === 'ExitCode');
        end({
          kind: 'end',
          ...(cause?.message ? { exitCode: Number(cause.message) } : failed ? {} : { exitCode: 0 }),
          // A command that exits non-zero is reported as a Failure carrying its exit code: that is the command's
          // answer, not an error of the connection.
          ...(failed && !cause && status.message ? { reason: status.message } : {})
        });
      }
    );
  } catch (err) {
    throw new KubeApiError(`Could not open a shell: ${errorMessage(err)}`);
  }
  socket.on('close', () => end({ kind: 'end' }));
  socket.on('error', err => end({ kind: 'end', reason: err.message }));

  return {
    stop: async () => {
      if (ended) return;
      ended = true;
      stdin.push(null);
      socket.close();
      await bestEffort(hangUp(config, pod, options.container, shellId), 'end a shell', log);
    },
    write: data => {
      // A socket that is closing refuses to send, and that would throw out of the input's own handler.
      if (ended || socket.readyState !== 1) return;
      try {
        stdin.push(Buffer.from(data, 'utf8'));
      } catch {
        // the session ended between the check and the send
      }
    },
    resize: (cols, rows) => stdout.setSize(cols, rows)
  };
}

/**
 * A command in a container with no terminal and no input: stdout and stderr arrive apart (`channel`), and the
 * stream ends with the command's exit code. This is the assistant's one-shot exec; the shell above is the user's.
 */
async function startExecPlain(
  config: KubeConfig,
  pod: PodRef,
  options: ExecOptions,
  onSignal: (signal: StreamSignal) => void
): Promise<StreamHandle> {
  const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
  const sink = (channel: 'stdout' | 'stderr') =>
    new Writable({
      write(chunk: Buffer, _enc, done) {
        // Raw bytes, as for the shell: a character split across two frames is only whole once both have arrived.
        const data = decoders[channel].write(chunk);
        if (data) onSignal({ kind: 'data', data, channel });
        done();
      }
    });
  let ended = false;
  const end = (signal: Extract<StreamSignal, { kind: 'end' }>) => {
    if (ended) return;
    ended = true;
    for (const channel of ['stdout', 'stderr'] as const) {
      const rest = decoders[channel].end();
      if (rest) onSignal({ kind: 'data', data: rest, channel });
    }
    onSignal(signal);
  };

  let socket: Awaited<ReturnType<Exec['exec']>>;
  try {
    socket = await new Exec(config).exec(
      pod.namespace,
      pod.name,
      options.container,
      options.command,
      sink('stdout'),
      sink('stderr'),
      null,
      false,
      status => {
        const failed = status.status === 'Failure';
        const cause = status.details?.causes?.find(c => c.reason === 'ExitCode');
        end({
          kind: 'end',
          ...(cause?.message ? { exitCode: Number(cause.message) } : failed ? {} : { exitCode: 0 }),
          ...(failed && !cause && status.message ? { reason: status.message } : {})
        });
      }
    );
  } catch (err) {
    throw new KubeApiError(`Could not run the command: ${errorMessage(err)}`);
  }
  socket.on('close', () => end({ kind: 'end' }));
  socket.on('error', err => end({ kind: 'end', reason: err.message }));

  return {
    stop: () => {
      ended = true;
      socket.close();
    }
  };
}
