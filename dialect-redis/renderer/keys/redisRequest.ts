// ──────────────────────────────────────────────
// Reads of the Keys tab that an `AbortSignal` can stop: the worker is told too (`redis:cancel`), so that a search over
// millions of keys ends when nobody waits for it any more.
// ──────────────────────────────────────────────

import { extensionInvoke } from '@host/renderer/ipc';
import { log as rootLog } from '@host/renderer/log';
import { bestEffort } from '@shared/utils/async';

const log = rootLog.child('redis-keys');

let nextRequest = 1;

function newRequestId(): string {
  return `keys-${nextRequest++}`;
}

function cancelRedisRequest(connectionId: string, requestId: string): void {
  void bestEffort(
    () => extensionInvoke('redis:cancel', { connectionId, requestId }),
    'cancel redis request',
    log
  );
}

/** Runs `call` with a request id of its own, and cancels it in the worker when `signal` aborts before the answer. */
export async function readRedis<T>(
  connectionId: string,
  signal: AbortSignal,
  call: (requestId: string) => Promise<T>
): Promise<T> {
  signal.throwIfAborted();
  const requestId = newRequestId();
  const cancel = () => cancelRedisRequest(connectionId, requestId);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const result = await call(requestId);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
