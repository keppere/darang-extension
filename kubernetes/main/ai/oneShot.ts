import type { KubeStreamEvent } from '@ext/kubernetes/shared/types';
import { bestEffort } from '@shared/utils/async';
import { truncateUtf8 } from '@host/main/aiTools';
import { log as rootLog } from '@host/main/log';

const log = rootLog.child('ai-oneshot');

/**
 * Read a log, a command or a kubectl run to its end in main and hand back what it said.
 *
 * Streams were made for a window (`kube:stream-event`); the assistant wants an answer. This starts the stream with
 * a sink of ours, keeps a bounded amount of output, and ends on whichever comes first: the stream's own end, the
 * deadline, an abort, or the byte cap. In every case the stream is stopped, so nothing keeps reading (or running)
 * after the answer is given. Nothing here reaches a window.
 */

export type OneShotEnd = 'completed' | 'timeout' | 'aborted' | 'cap' | 'error';

export interface OneShotOptions {
  /** What is kept of each output, in bytes of UTF-8. */
  maxBytes: number;
  /**
   * `head` keeps the first bytes (a command's output), `tail` keeps the last (a log's newest lines). Reading stops at
   * `readCapBytes` either way, so a tail is the tail of what was read, and `truncated` says so.
   */
  keep: 'head' | 'tail';
  /** The most one output is read before the stream is stopped. Defaults to `maxBytes` for `head`, 16 times for `tail`. */
  readCapBytes?: number;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface OneShotResult {
  stdout: string;
  stderr: string;
  /** The command's exit code, when the stream ended by itself and said one. */
  exitCode?: number;
  endedBy: OneShotEnd;
  /** Output was dropped: more arrived than `maxBytes`, or the read cap stopped the stream. */
  truncated: { stdout: boolean; stderr: boolean };
  /** Why the stream ended badly (a refused log, a closed socket), in the cluster's words. */
  error?: string;
}

/** What `start` gives back so the sink can end the stream. */
export interface OneShotHandle {
  stop(): void | Promise<void>;
}

type Channel = 'stdout' | 'stderr';

/**
 * Run `start` with a sink and collect. `start` receives the function to pass as the stream's sink; it may deliver
 * events before it resolves (the worker's first frames can beat the reply that names the stream), so they are kept.
 * A `start` that rejects rejects here after the deadline timer is cleared.
 */
export async function collectOneShot(
  start: (onEvent: (event: KubeStreamEvent) => void) => Promise<OneShotHandle>,
  options: OneShotOptions
): Promise<OneShotResult> {
  const readCap =
    options.readCapBytes ?? (options.keep === 'head' ? options.maxBytes : options.maxBytes * 16);
  const text: Record<Channel, string> = { stdout: '', stderr: '' };
  const bytes: Record<Channel, number> = { stdout: 0, stderr: 0 };
  const truncated = { stdout: false, stderr: false };
  let exitCode: number | undefined;
  let error: string | undefined;
  let endedBy: OneShotEnd | undefined;
  let handle: OneShotHandle | undefined;
  let stopped = false;

  let finish!: () => void;
  const done = new Promise<void>(resolve => {
    finish = resolve;
  });

  const stop = () => {
    if (stopped || !handle) return;
    stopped = true;
    const stoppable = handle;
    void bestEffort(() => stoppable.stop(), 'stop the stream', log);
  };
  const end = (by: OneShotEnd) => {
    if (endedBy) return;
    endedBy = by;
    finish();
    stop();
  };

  const onEvent = (event: KubeStreamEvent) => {
    if (endedBy) return;
    if (event.kind === 'end') {
      if (event.exitCode !== undefined) exitCode = event.exitCode;
      if (event.reason) error = event.reason;
      end(event.reason && event.exitCode === undefined ? 'error' : 'completed');
      return;
    }
    const channel: Channel = event.channel === 'stderr' ? 'stderr' : 'stdout';
    const size = Buffer.byteLength(event.data, 'utf8');
    const room = Math.max(0, readCap - bytes[channel]);
    if (size > room) {
      // Keep what fits, say it was cut, and stop reading: more would only be dropped.
      text[channel] += truncateUtf8(event.data, room, 'start');
      bytes[channel] = readCap;
      truncated[channel] = true;
      end('cap');
      return;
    }
    text[channel] += event.data;
    bytes[channel] += size;
  };

  const timer = setTimeout(() => end('timeout'), options.timeoutMs);
  const onAbort = () => end('aborted');
  if (options.signal?.aborted) endedBy = 'aborted';
  else options.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    try {
      handle = await start(onEvent);
    } catch (err) {
      endedBy ??= 'error';
      finish();
      throw err;
    }
    // The deadline, an abort or an early end may have come while the stream was starting.
    if (endedBy) {
      stop();
    } else {
      await done;
    }
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
    // Stopped in every case, the ones that ended by themselves included: a stop of an ended stream is a no-op.
    stop();
  }

  const out = {} as Record<Channel, string>;
  for (const channel of ['stdout', 'stderr'] as const) {
    const kept =
      options.keep === 'head'
        ? truncateUtf8(text[channel], options.maxBytes, 'start')
        : truncateUtf8(text[channel], options.maxBytes, 'end');
    if (kept.length !== text[channel].length) truncated[channel] = true;
    out[channel] = kept;
  }
  return {
    stdout: out.stdout,
    stderr: out.stderr,
    ...(exitCode !== undefined ? { exitCode } : {}),
    endedBy: endedBy ?? 'completed',
    truncated,
    ...(error ? { error } : {})
  };
}
