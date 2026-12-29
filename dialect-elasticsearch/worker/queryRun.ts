import { enrichEsError } from './ElasticsearchAdapter.core';

/** Elasticsearch refuses a page or a result window larger than this (`index.max_result_window`). */
export const ES_MAX_PAGE_SIZE = 10_000;

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: string; message?: string };
  return (
    e.name === 'AbortError' ||
    e.name === 'RequestAbortedError' ||
    e.code === 'ECANCEL' ||
    // Exact driver wording only: a server error that merely contains "aborted" must stay an error.
    (typeof e.message === 'string' &&
      (e.message.includes('The operation was aborted') || e.message.includes('Request aborted')))
  );
}

export function handleQueryError(err: unknown, signal?: AbortSignal): never {
  const tagged = (err as { code?: string } | null)?.code === 'ECANCEL';
  // A user cancel only: a driver or proxy "aborted" message without our signal stays an error.
  if (tagged || (signal?.aborted && isAbortError(err))) {
    if (tagged) throw err;
    const cancelErr = new Error('Query execution was cancelled');
    (cancelErr as { code?: string; cause?: unknown }).code = 'ECANCEL';
    (cancelErr as { code?: string; cause?: unknown }).cause = err;
    throw cancelErr;
  }
  if (signal?.aborted) {
    const cancelErr = new Error('Query execution was cancelled');
    (cancelErr as { code?: string; cause?: unknown }).code = 'ECANCEL';
    (cancelErr as { code?: string; cause?: unknown }).cause = err;
    throw cancelErr;
  }
  throw enrichEsError(err);
}

export function checkSignal(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const cancelErr = new Error('Query execution was cancelled');
    (cancelErr as { code?: string }).code = 'ECANCEL';
    throw cancelErr;
  }
}
