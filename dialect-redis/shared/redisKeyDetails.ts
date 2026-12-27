// ──────────────────────────────────────────────
// What the key table shows about each key besides its name. The window asks for the columns it needs: every one for a
// page of rows, only the sorted one for a database sort (which reads it for every matching key).
// ──────────────────────────────────────────────

import { isRecord } from '@shared/utils/guards';
import { invalidRedisRequest, parseKeyListRequest } from './ops';

export const REDIS_KEY_DETAIL_COLUMNS = [
  'type',
  'ttl',
  'memory',
  'encoding',
  'length',
  'idle',
  'preview'
] as const;

export type RedisKeyDetailColumn = (typeof REDIS_KEY_DETAIL_COLUMNS)[number];

/** Most keys one call takes. */
export const REDIS_KEY_DETAILS_MAX = 500;
/** A preview is cut to this many characters. */
export const REDIS_PREVIEW_CHARS = 200;

export interface RedisKeyDetailsRequest {
  database: number;
  /** Base64 keys, at most `REDIS_KEY_DETAILS_MAX`. */
  keys: string[];
  columns: RedisKeyDetailColumn[];
}

/** One key's details: a column that was not asked for is absent, one the server refused (or has no value for) is null. */
export interface RedisKeyDetails {
  /** `TYPE`: `none` when the key is gone. */
  type?: string;
  /** `PTTL`: `-1` without expiry, `-2` when the key is gone. */
  ttlMs?: string;
  memoryBytes?: string | null;
  encoding?: string | null;
  /** Bytes of a string, entries of a collection; null for other types. */
  length?: string | null;
  /** Seconds since the key was last read or written. */
  idleSeconds?: string | null;
  /** The start of the value on one line. */
  preview?: string | null;
}

export function parseKeyDetailsRequest(req: unknown): RedisKeyDetailsRequest {
  const base = parseKeyListRequest(req, REDIS_KEY_DETAILS_MAX);
  const columns = isRecord(req) ? req.columns : undefined;
  const isColumn = (value: unknown): value is RedisKeyDetailColumn =>
    REDIS_KEY_DETAIL_COLUMNS.some(column => column === value);
  if (!Array.isArray(columns) || columns.length === 0 || !columns.every(isColumn)) {
    throw invalidRedisRequest(`columns must be some of ${REDIS_KEY_DETAIL_COLUMNS.join(', ')}`);
  }
  return { ...base, columns: [...new Set(columns)] };
}
