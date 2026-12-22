// ──────────────────────────────────────────────
// The key browser's data shapes: keys and values are bytes, numbers and
// cursors are strings, and SCAN pages by a per-node cursor map so Cluster (R9) is not a retrofit.
// ──────────────────────────────────────────────

/**
 * A key, field, member or value as it crosses IPC: its exact bytes (base64) and how to show it. `display` is the text
 * when the bytes are UTF-8, and a redis-cli style escape (`\xff`) otherwise. Every operation addresses a key by `bytes`.
 */
export interface RedisBytes {
  bytes: string;
  display: string;
  isUtf8: boolean;
}

/**
 * Where a SCAN is: node id → that node's cursor (a decimal string, which may exceed 2^53). A node that finished is
 * absent. A standalone server is the one node `REDIS_STANDALONE_NODE`.
 */
export type RedisScanCursor = Readonly<Record<string, string>>;

export const REDIS_STANDALONE_NODE = 'standalone';

/** Decision Q2: each SCAN call asks for this many. */
export const REDIS_SCAN_COUNT = 500;
/** A page stops once it holds this many keys (default) ... */
export const REDIS_SCAN_PAGE_KEYS = 1000;
/** ... or after about this long, so a sparse MATCH returns (with its cursor) instead of holding the call. */
export const REDIS_SCAN_BUDGET_MS = 200;
/** Decision Q2: the browser stops at this many loaded keys until the user asks for more; dedupe holds at most this many. */
export const REDIS_KEY_LOAD_LIMIT = 10_000;
/** Most keys `redis.keyTypes` takes in one call. */
export const REDIS_KEY_TYPES_MAX = 1000;
/** A string value is read up to this many bytes (D6). */
export const REDIS_STRING_READ_BYTES = 1024 * 1024;
/** Default and largest page of a hash, list, set, sorted set or stream. */
export const REDIS_VALUE_PAGE = 200;
export const REDIS_VALUE_PAGE_MAX = 1000;

export interface RedisScanRequest {
  /** Logical database index. */
  database: number;
  /** SCAN `MATCH` glob; absent matches every key. */
  match?: string;
  /** SCAN `TYPE` filter (`string`, `hash`, `ReJSON-RL`, …). */
  type?: string;
  /** Absent: start from the beginning. */
  cursor?: RedisScanCursor;
  /** Keys to collect before returning (1 to `REDIS_KEY_LOAD_LIMIT`). */
  pageKeys?: number;
  /** Time to spend before returning, in ms (10 to 5 000). */
  budgetMs?: number;
}

export interface RedisScanPage {
  /**
   * The page's keys, without duplicates within it. SCAN returns every key present for the whole scan at least once, so a
   * key may come back in a later page: the browser dedupes across pages with `createKeyDeduper`.
   */
  keys: RedisBytes[];
  /** Where the next page starts; empty when `done`. */
  cursor: RedisScanCursor;
  done: boolean;
  /** SCAN calls this page made (at least one unless `done` on arrival). */
  scanCalls: number;
  /** Cluster mode: shards scanned again from the start because their master changed (a failover). */
  restartedNodes?: number;
}

export interface RedisKeyRequest {
  database: number;
  /** The key's bytes, base64 (`RedisBytes.bytes`). */
  key: string;
}

export interface RedisKeyInfo {
  /** `TYPE`: `none` when the key does not exist. */
  type: string;
  /** `PTTL`: `-1` without expiry, `-2` when the key does not exist. */
  ttlMs: string;
  /** `MEMORY USAGE`, or null when the server or the ACL user does not allow it. */
  memoryBytes: string | null;
  /** `OBJECT ENCODING`, or null when not allowed. */
  encoding: string | null;
  /** Bytes of a string, entries of a hash, list, set, sorted set or stream; null for other types. */
  length: string | null;
}

export interface RedisKeyTypesRequest {
  database: number;
  /** Base64 keys, at most `REDIS_KEY_TYPES_MAX`. */
  keys: string[];
}

export interface RedisReadValueRequest extends RedisKeyRequest {
  /** Where the page starts: a HSCAN/SSCAN cursor, a list or sorted-set offset, or the last stream id read. */
  cursor?: string;
  /** Entries per page (1 to `REDIS_VALUE_PAGE_MAX`). */
  count?: number;
}

export interface RedisFieldValue {
  field: RedisBytes;
  value: RedisBytes;
}

/** One page of a key's value, by type. `nextCursor` is null on the last page. */
export type RedisValuePage =
  | { type: 'string'; value: RedisBytes; totalBytes: string; truncated: boolean }
  | { type: 'hash'; entries: RedisFieldValue[]; length: string; nextCursor: string | null }
  | {
      type: 'list';
      items: { index: string; value: RedisBytes }[];
      length: string;
      nextCursor: string | null;
    }
  | { type: 'set'; members: RedisBytes[]; length: string; nextCursor: string | null }
  | {
      type: 'zset';
      members: { member: RedisBytes; score: string }[];
      length: string;
      nextCursor: string | null;
    }
  | {
      type: 'stream';
      entries: { id: string; fields: RedisFieldValue[] }[];
      length: string;
      nextCursor: string | null;
    }
  | { type: 'missing' }
  /** A type the browser has no reader for yet (module types such as `ReJSON-RL`, R11). */
  | { type: 'other'; redisType: string };

/**
 * Drops keys already seen, by their bytes, across pages. It remembers at most `cap` keys (decision Q2's load limit), so
 * memory stays bounded: a key first seen after the cap is reported new and not remembered, so a repeat of it passes
 * too. The browser stops loading at the cap until the user asks for more, so within the cap the answer is exact.
 */
export function createKeyDeduper(cap = REDIS_KEY_LOAD_LIMIT): {
  isNew(key: RedisBytes): boolean;
  readonly size: number;
} {
  const seen = new Set<string>();
  return {
    isNew(key) {
      if (seen.has(key.bytes)) return false;
      if (seen.size < cap) seen.add(key.bytes);
      return true;
    },
    get size() {
      return seen.size;
    }
  };
}
