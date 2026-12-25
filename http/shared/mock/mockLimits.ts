export const MIN_MOCK_PORT = 1024;
export const MAX_MOCK_PORT = 65_535;
export const MAX_MOCK_DELAY_MS = 10_000;
export const MAX_MOCK_LOG = 200;
export const MAX_MOCK_SERVERS = 10;
export const MAX_MOCK_ROUTES = 5_000;
export const MAX_MOCK_EXAMPLES = 200;
/** Of one query, or of the headers of one example. Each is looked at for every request that comes. */
export const MAX_MOCK_PARAMETERS = 1_000;
/** Of all texts of the routes together. A collection that syncs is smaller. */
export const MAX_MOCK_CHARACTERS = 8_000_000;

export const portProblem = (port: number): string | undefined =>
  Number.isInteger(port) && port >= MIN_MOCK_PORT && port <= MAX_MOCK_PORT
    ? undefined
    : `Enter a port from ${MIN_MOCK_PORT} to ${MAX_MOCK_PORT}, or nothing for any free one.`;

export const delayProblem = (delayMs: number): string | undefined =>
  Number.isInteger(delayMs) && delayMs >= 0 && delayMs <= MAX_MOCK_DELAY_MS
    ? undefined
    : `Enter a delay from 0 to ${MAX_MOCK_DELAY_MS.toLocaleString('en')} ms.`;

/** An interim status is no answer, and a client takes other numbers for a broken server. */
export const isServedStatus = (status: number): boolean =>
  Number.isInteger(status) && status >= 200 && status <= 599;
