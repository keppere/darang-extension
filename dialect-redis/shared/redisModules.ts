// ──────────────────────────────────────────────
// RedisJSON and Search. Search is detected by its own commands in `COMMAND INFO`, never by `MODULE LIST` or the
// server's name, so Valkey's bundle (a reduced Search) and Redis 8 each show exactly what they can run; a JSON document
// shows by its key's type. Request shapes and the checks main runs on them.
// Process-neutral: no Node, Electron or React imports.
// ──────────────────────────────────────────────

import { isRecord } from '@shared/utils/guards';
import { invalidRedisRequest, parseKeyRequest } from './ops';
import type { RedisBytes, RedisKeyRequest } from './redisKeys';

/** The commands each feature needs, as `COMMAND INFO` names them. */
export const REDIS_MODULE_COMMANDS = {
  searchList: 'FT._LIST',
  searchInfo: 'FT.INFO',
  search: 'FT.SEARCH'
} as const;

export type RedisModuleFeature = keyof typeof REDIS_MODULE_COMMANDS;
export type RedisModuleFeatures = Readonly<Record<RedisModuleFeature, boolean>>;

export const NO_REDIS_MODULE_FEATURES: RedisModuleFeatures = {
  searchList: false,
  searchInfo: false,
  search: false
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
  /** The query string (`*`, `@name:Ann`, `hello world`). */
  query: string;
  /** Documents to skip, and how many to give (at most `REDIS_SEARCH_PAGE_MAX`). */
  offset: number;
  count: number;
  sortBy?: { field: string; direction: 'ASC' | 'DESC' };
  /** The fields to give; absent gives the whole document. */
  fields?: string[];
}

export interface RedisSearchQueryResult {
  /** The returned fields' names (without the key), in the order they first appear. */
  columns: string[];
  rows: RedisSearchRow[];
  /** Every match, not only this page. */
  total: string | null;
}

export interface RedisSearchRow {
  key: RedisBytes;
  /** Cells as display text; a document may lack a field. */
  fields: Record<string, string>;
}

const MAX_QUERY_LENGTH = 4096;
/** Most fields a search returns (`FT.CREATE` takes at most 1024). */
const MAX_SEARCH_FIELDS = 1024;
/** Most documents one search page gives. */
export const REDIS_SEARCH_PAGE_MAX = 1000;
const INDEX_NAME = /^[^\s]{1,256}$/;

const invalid = invalidRedisRequest;

export function jsonPath(value: unknown): string {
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

export function jsonText(value: unknown, what: string): string {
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
  return { ...base, path: jsonPath((req as Record<string, unknown>).path) };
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
  if (typeof r.query !== 'string' || r.query.length === 0 || r.query.length > MAX_QUERY_LENGTH) {
    throw invalid('query must be a non-empty string');
  }
  const isCount = (value: unknown, max: number): value is number =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max;
  if (!isCount(r.offset, Number.MAX_SAFE_INTEGER)) throw invalid('offset must be a whole number');
  if (!isCount(r.count, REDIS_SEARCH_PAGE_MAX) || r.count === 0) {
    throw invalid(`count must be from 1 to ${REDIS_SEARCH_PAGE_MAX}`);
  }
  const isField = (value: unknown): value is string =>
    typeof value === 'string' && value !== '' && value.length <= MAX_QUERY_LENGTH;
  const { fields } = r;
  if (
    fields !== undefined &&
    !(
      Array.isArray(fields) &&
      fields.length > 0 &&
      fields.length <= MAX_SEARCH_FIELDS &&
      fields.every(isField)
    )
  ) {
    throw invalid('fields must be a list of field names');
  }
  const search = {
    ...base,
    query: r.query,
    offset: r.offset,
    count: r.count,
    ...(fields !== undefined && { fields })
  };
  if (r.sortBy === undefined) return search;
  const { field, direction } = isRecord(r.sortBy) ? r.sortBy : {};
  if (!isField(field)) throw invalid('sortBy.field must be a field name');
  if (direction !== 'ASC' && direction !== 'DESC') {
    throw invalid('sortBy.direction must be ASC or DESC');
  }
  return { ...search, sortBy: { field, direction } };
}
