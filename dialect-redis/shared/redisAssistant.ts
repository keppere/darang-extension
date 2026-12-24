// ──────────────────────────────────────────────
// How the assistant reads a Redis or Valkey server: the words it is told, and its sample query.
// ──────────────────────────────────────────────

import type { QueryResult } from '@shared/types/query.types';

export const REDIS_READ_STATEMENT =
  'one Redis command that only reads, such as GET, HGETALL, LRANGE, ZRANGE, SCAN, TYPE or TTL, one per line';

export const REDIS_SAMPLE_TARGET =
  'a key name or a glob pattern such as user:*, and the result is example key names found by one short SCAN (none found does not prove there is none; key values are not included)';

/** Keys one sample SCAN looks at: enough to meet a common pattern, too few to be felt by the server. */
const SAMPLE_SCAN_COUNT = 1_000;

/** One argument of a console command, quoted so that no text can end it or start another command. */
export function quoteRedisArgument(text: string): string {
  let out = '';
  for (const char of text) {
    const code = char.charCodeAt(0);
    if (char === '\\' || char === '"') out += `\\${char}`;
    else if (code < 0x20 || code === 0x7f) out += `\\x${code.toString(16).padStart(2, '0')}`;
    else out += char;
  }
  return `"${out}"`;
}

export function redisSampleQuery(pattern: string): string {
  return `SCAN 0 MATCH ${quoteRedisArgument(pattern)} COUNT ${SAMPLE_SCAN_COUNT}`;
}

/** The key names in a mapped SCAN reply: its second row holds them all, as one JSON array. */
export function redisSampleRecords(result: QueryResult): Record<string, unknown>[] {
  const keys: unknown = JSON.parse(String(result.rows[1]?.value ?? '[]'));
  return Array.isArray(keys) ? keys.map(key => ({ key })) : [];
}
