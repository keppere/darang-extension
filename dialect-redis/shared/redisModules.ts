// ──────────────────────────────────────────────
// RedisJSON and Search: each feature is detected by its own
// command in `COMMAND INFO`, never by `MODULE LIST` or the server's name, so Valkey's bundle (JSON, a reduced Search)
// and Redis 8 each show exactly what they can run. Request shapes and the checks main runs on them.
// Process-neutral: no Node, Electron or React imports.
// ──────────────────────────────────────────────

import { isRecord } from '@shared/utils/guards';
import { invalidRedisRequest, parseKeyRequest } from './ops';
import type { RedisKeyRequest } from './redisKeys';

/** The commands each feature needs, as `COMMAND INFO` names them. */
export const REDIS_MODULE_COMMANDS = {
  jsonGet: 'JSON.GET',
  jsonSet: 'JSON.SET',
  jsonDel: 'JSON.DEL',
  searchList: 'FT._LIST',
  searchInfo: 'FT.INFO',
  search: 'FT.SEARCH',
  aggregate: 'FT.AGGREGATE'
} as const;

export type RedisModuleFeature = keyof typeof REDIS_MODULE_COMMANDS;
export type RedisModuleFeatures = Readonly<Record<RedisModuleFeature, boolean>>;

export const NO_REDIS_MODULE_FEATURES: RedisModuleFeatures = {
  jsonGet: false,
  jsonSet: false,
  jsonDel: false,
  searchList: false,
  searchInfo: false,
  search: false,
  aggregate: false
};

/** A JSON document read for the editor: the whole value at `path`, as the server serializes it. */
export interface RedisJsonValue {
  path: string;
  /** `JSON.GET key path` (with `$…` paths, a JSON array of the matches). */
  json: string;
}

/** `TYPE` of a RedisJSON key, on Redis and on Valkey's bundle. */
export const REDIS_JSON_TYPE = 'ReJSON-RL';

/** The editor refuses a document larger than this (it holds the whole text). */
export const REDIS_JSON_MAX_BYTES = 4 * 1024 * 1024;
const MAX_PATH_LENGTH = 1024;

export interface RedisJsonPathRequest extends RedisKeyRequest {
  /** A JSONPath (`$`, `$.a.b`, `$..c`) or a legacy path (`.a`). */
  path: string;
}

export interface RedisJsonSetRequest extends RedisJsonPathRequest {
  /** The new value at `path`, JSON text. */
  value: string;
  /** What `JSON.GET key path` gave when the editor loaded it; the save fails (`REDIS_CONFLICT`) if it changed. */
  expected: string;
}

export interface RedisJsonDelRequest extends RedisJsonPathRequest {
  expected: string;
}

export interface RedisSearchField {
  name: string;
  /** The attribute's alias, when it differs from `name` (a JSON path's `AS`). */
  alias: string | null;
  type: string;
}

export interface RedisSearchIndexInfo {
  name: string;
  /** `HASH` or `JSON`. */
  keyType: string;
  prefixes: string[];
  fields: RedisSearchField[];
  numDocs: string;
  /** `percent_indexed` as reported (`1` when done), or null. */
  percentIndexed: string | null;
  indexingFailures: string | null;
}

export interface RedisSearchIndexRequest {
  database: number;
  index: string;
}

export interface RedisSearchQueryRequest extends RedisSearchIndexRequest {
  mode: 'search' | 'aggregate';
  /** The query string (`*`, `@name:Ann`, `hello world`). */
  query: string;
  /** Options after the query, already split (`LIMIT 0 10`, `RETURN 1 name`, `GROUPBY …`). */
  args: string[];
}

export interface RedisSearchQueryResult {
  columns: string[];
  /** Cells as display text. */
  rows: Record<string, string>[];
  total: string | null;
}

const MAX_SEARCH_ARGS = 64;
const MAX_ARG_LENGTH = 4096;
const INDEX_NAME = /^[^\s]{1,256}$/;

const invalid = invalidRedisRequest;

function path(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_PATH_LENGTH ||
    /[\r\n]/.test(value) ||
    !(value.startsWith('$') || value.startsWith('.'))
  ) {
    throw invalid('path must be a JSONPath starting with $ (or a legacy path starting with .)');
  }
  return value;
}

function jsonText(value: unknown, what: string): string {
  if (typeof value !== 'string' || new TextEncoder().encode(value).length > REDIS_JSON_MAX_BYTES) {
    throw invalid(`${what} must be JSON text of at most ${REDIS_JSON_MAX_BYTES} bytes`);
  }
  try {
    JSON.parse(value);
  } catch {
    throw invalid(`${what} must be valid JSON`);
  }
  return value;
}

export function parseJsonPathRequest(req: unknown): RedisJsonPathRequest {
  const base = parseKeyRequest(req);
  return { ...base, path: path((req as Record<string, unknown>).path) };
}

export function parseJsonSetRequest(req: unknown): RedisJsonSetRequest {
  const base = parseJsonPathRequest(req);
  const r = req as Record<string, unknown>;
  return { ...base, value: jsonText(r.value, 'value'), expected: jsonText(r.expected, 'expected') };
}

export function parseJsonDelRequest(req: unknown): RedisJsonDelRequest {
  const base = parseJsonPathRequest(req);
  return { ...base, expected: jsonText((req as Record<string, unknown>).expected, 'expected') };
}

/** `FT._LIST`'s request: any database, though only database 0 has indexes. */
export function parseSearchListRequest(req: unknown): { database: number } {
  if (!isRecord(req) || !Number.isInteger(req.database) || (req.database as number) < 0) {
    throw invalid('database must be a database index');
  }
  return { database: req.database as number };
}

export function parseSearchIndexRequest(req: unknown): RedisSearchIndexRequest {
  if (!isRecord(req)) throw invalid('the request must be an object');
  if (req.database !== 0) throw invalid('Search indexes live in database 0');
  if (typeof req.index !== 'string' || !INDEX_NAME.test(req.index)) {
    throw invalid('index must be an index name');
  }
  return { database: 0, index: req.index };
}

export function parseSearchQueryRequest(req: unknown): RedisSearchQueryRequest {
  const base = parseSearchIndexRequest(req);
  const r = req as Record<string, unknown>;
  if (r.mode !== 'search' && r.mode !== 'aggregate')
    throw invalid('mode must be search or aggregate');
  if (typeof r.query !== 'string' || r.query.length === 0 || r.query.length > MAX_ARG_LENGTH) {
    throw invalid('query must be a non-empty string');
  }
  if (
    !Array.isArray(r.args) ||
    r.args.length > MAX_SEARCH_ARGS ||
    !r.args.every(arg => typeof arg === 'string' && arg.length <= MAX_ARG_LENGTH)
  ) {
    throw invalid(`args must be at most ${MAX_SEARCH_ARGS} strings`);
  }
  return { ...base, mode: r.mode, query: r.query, args: r.args as string[] };
}
