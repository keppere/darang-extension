/**
 * Request headers that people set, each with its usual values. One whose value is another each time (an id, a key, a date) has none, and
 * neither has `Authorization`, which Sign-in writes. Those that the engine sets itself are not here.
 */
const HEADERS: Readonly<Record<string, readonly string[]>> = {
  Accept: [
    'application/json',
    'application/xml',
    'application/x-ndjson',
    'application/pdf',
    'text/html',
    'text/plain',
    'text/csv',
    'text/event-stream',
    'image/*',
    '*/*'
  ],
  'Accept-Charset': ['utf-8', 'iso-8859-1'],
  'Accept-Encoding': ['gzip, deflate, br, zstd', 'gzip', 'br', 'zstd', 'identity'],
  'Accept-Language': ['en', 'en-US,en;q=0.9', 'de', 'es', 'fr', 'ja', 'pt-BR', 'zh-CN', '*'],
  'Access-Control-Request-Headers': ['authorization', 'content-type', 'authorization,content-type'],
  'Access-Control-Request-Method': ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  Authorization: [],
  'Cache-Control': ['no-cache', 'no-store', 'max-age=0', 'only-if-cached'],
  'Content-Disposition': ['attachment', 'inline'],
  'Content-Language': ['en', 'de', 'es', 'fr', 'ja', 'pt-BR', 'zh-CN'],
  // Not `multipart/form-data`: it is nothing without the boundary, which the body brings.
  'Content-Type': [
    'application/json',
    'application/x-www-form-urlencoded',
    'application/xml',
    'application/merge-patch+json',
    'application/json-patch+json',
    'application/x-ndjson',
    'application/octet-stream',
    'text/plain; charset=utf-8',
    'text/csv',
    'text/xml'
  ],
  Cookie: [],
  DNT: ['1', '0'],
  Forwarded: [],
  'Idempotency-Key': [],
  'If-Match': ['*'],
  'If-Modified-Since': [],
  'If-None-Match': ['*'],
  'If-Unmodified-Since': [],
  Origin: [],
  Pragma: ['no-cache'],
  Prefer: [
    'return=minimal',
    'return=representation',
    'respond-async',
    'handling=strict',
    'handling=lenient'
  ],
  Range: ['bytes=0-1023'],
  Referer: [],
  traceparent: [],
  'User-Agent': [],
  'X-Api-Key': [],
  'X-Correlation-Id': [],
  'X-Forwarded-For': [],
  'X-Forwarded-Proto': ['https', 'http'],
  'X-HTTP-Method-Override': ['PUT', 'PATCH', 'DELETE'],
  'X-Request-Id': [],
  'X-Requested-With': ['XMLHttpRequest']
};

export const HEADER_NAMES: readonly string[] = Object.keys(HEADERS);

const VALUES = new Map(
  Object.entries(HEADERS).map(([name, values]) => [name.toLowerCase(), values])
);
const NONE: readonly string[] = [];

/** The usual values of a header, whatever case its name is typed in. */
export const headerValuesOf = (name: string): readonly string[] =>
  VALUES.get(name.trim().toLowerCase()) ?? NONE;
