import type { HttpRunStart } from './run.types';

export const MAX_ITERATIONS = 10_000;
/** Of one run, each iteration counted. A report has a line for every one of them. */
export const MAX_RUN_REQUESTS = 100_000;
export const MAX_PAUSE_MS = 10 * 60_000;

/** Why a run of this size cannot start, or `undefined`. */
export function runSizeProblem(requestCount: number, iterations: number): string | undefined {
  if (requestCount === 0) return 'Choose at least one request to run.';
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_ITERATIONS) {
    return `Enter how many times to run: from 1 to ${MAX_ITERATIONS.toLocaleString('en')}.`;
  }
  const total = requestCount * iterations;
  if (total > MAX_RUN_REQUESTS) {
    return `This run would send ${total.toLocaleString('en')} requests, and ${MAX_RUN_REQUESTS.toLocaleString('en')} is the limit. Leave out some of them, or run it fewer times.`;
  }
  return undefined;
}

export function pauseProblem(pauseMs: number): string | undefined {
  return Number.isInteger(pauseMs) && pauseMs >= 0 && pauseMs <= MAX_PAUSE_MS
    ? undefined
    : `Enter a pause from 0 to ${MAX_PAUSE_MS.toLocaleString('en')} ms.`;
}

/** Why a run cannot start, whatever the window checked. */
export const startProblem = (
  { requests, options }: Pick<HttpRunStart, 'requests' | 'options'>,
  iterations: number
): string | undefined =>
  runSizeProblem(requests.length, iterations) ?? pauseProblem(options.pauseMs);
