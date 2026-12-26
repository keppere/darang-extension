import { errorMessage } from './errors';
import type { Logger } from './logger';

/** Wait `ms`; rejects with `signal.reason` if the signal aborts before or during the wait. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error('Aborted'));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Let pending I/O and paints run (`setTimeout` 0). */
export function yieldToEventLoop(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

/** Rejects when the signal aborts, without waiting for work that takes a moment to notice. */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const leave = (): void => reject(signal.reason as Error);
    if (signal.aborted) leave();
    signal.addEventListener('abort', leave, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', leave));
  });
}

/**
 * Run work whose failure is acceptable (closing a cursor, a best-effort ROLLBACK, a telemetry ping).
 * Never rejects: on failure it logs `${reason} failed: ${message}` at debug level and resolves undefined.
 */
export async function bestEffort<T>(
  work: Promise<T> | (() => Promise<T> | T),
  reason: string,
  log: Pick<Logger, 'debug'>
): Promise<T | undefined> {
  try {
    return await (typeof work === 'function' ? work() : work);
  } catch (err) {
    log.debug(`${reason} failed: ${errorMessage(err)}`);
    return undefined;
  }
}

/** The synchronous form of {@link bestEffort}. */
export function bestEffortSync<T>(
  work: () => T,
  reason: string,
  log: Pick<Logger, 'debug'>
): T | undefined {
  try {
    return work();
  } catch (err) {
    log.debug(`${reason} failed: ${errorMessage(err)}`);
    return undefined;
  }
}
