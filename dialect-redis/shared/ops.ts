// ──────────────────────────────────────────────
// The Redis pack's dialect ops and the checks main runs on their requests before
// they reach the worker. Op names start with `redis.`.
// ──────────────────────────────────────────────

import { isRecord } from '@shared/utils/guards';
import {
  REDIS_KEY_LOAD_LIMIT,
  REDIS_KEY_TYPES_MAX,
  REDIS_VALUE_PAGE_MAX,
  type RedisKeyInfo,
  type RedisKeyRequest,
  type RedisKeyTypesRequest,
  type RedisReadValueRequest,
  type RedisScanCursor,
  type RedisScanPage,
  type RedisScanRequest,
  type RedisValuePage
} from './redisKeys';
import type { RedisCommandDoc } from './redisCommandCatalog';
import type {
  RedisCreateKeyRequest,
  RedisEditResult,
  RedisEditValueRequest,
  RedisRenameKeyRequest,
  RedisSetTtlRequest
} from './redisEdits';
import type {
  RedisPubSubChannelsRequest,
  RedisPubSubChannelsResult,
  RedisPubSubMessage,
  RedisPubSubOpenRequest,
  RedisPubSubPublishRequest,
  RedisPubSubPublishResult,
  RedisPubSubSubRequest,
  RedisPubSubSubscriptions
} from './redisPubsub';
import type {
  RedisStreamActionRequest,
  RedisStreamActionResult,
  RedisStreamConsumerInfo,
  RedisStreamGroupRequest,
  RedisStreamOverview,
  RedisStreamPendingPage,
  RedisStreamPendingRequest,
  RedisStreamTailEntry,
  RedisStreamTailOpenRequest
} from './redisStreams';
import type { RedisClusterOverview } from './redisCluster';
import type {
  RedisJsonDelRequest,
  RedisJsonPathRequest,
  RedisJsonSetRequest,
  RedisJsonValue,
  RedisModuleFeatures,
  RedisSearchIndexInfo,
  RedisSearchIndexRequest,
  RedisSearchQueryRequest,
  RedisSearchQueryResult
} from './redisModules';

declare module '@host/shared/dialects/ops' {
  interface DialectOps {
    'redis.scanKeys': { req: RedisScanRequest; res: RedisScanPage };
    'redis.keyInfo': { req: RedisKeyRequest; res: RedisKeyInfo };
    'redis.keyTypes': { req: RedisKeyTypesRequest; res: string[] };
    'redis.readValue': { req: RedisReadValueRequest; res: RedisValuePage };
    'redis.commandDocs': { req: Record<string, never>; res: RedisCommandDoc[] };
    'redis.editValue': { req: RedisEditValueRequest; res: RedisEditResult };
    'redis.createKey': { req: RedisCreateKeyRequest; res: RedisEditResult };
    'redis.setKeyTtl': { req: RedisSetTtlRequest; res: RedisEditResult };
    'redis.renameKey': { req: RedisRenameKeyRequest; res: RedisEditResult };
    'redis.deleteKey': { req: RedisKeyRequest; res: RedisEditResult };
    'redis.pubsubSubscribe': { req: RedisPubSubSubRequest; res: RedisPubSubSubscriptions };
    'redis.pubsubUnsubscribe': { req: RedisPubSubSubRequest; res: RedisPubSubSubscriptions };
    'redis.pubsubPublish': { req: RedisPubSubPublishRequest; res: RedisPubSubPublishResult };
    'redis.pubsubChannels': { req: RedisPubSubChannelsRequest; res: RedisPubSubChannelsResult };
    'redis.streamInfo': { req: RedisKeyRequest; res: RedisStreamOverview };
    'redis.streamConsumers': { req: RedisStreamGroupRequest; res: RedisStreamConsumerInfo[] };
    'redis.streamPending': { req: RedisStreamPendingRequest; res: RedisStreamPendingPage };
    'redis.streamAction': { req: RedisStreamActionRequest; res: RedisStreamActionResult };
    'redis.clusterOverview': { req: Record<string, never>; res: RedisClusterOverview };
    'redis.moduleFeatures': { req: Record<string, never>; res: RedisModuleFeatures };
    'redis.jsonGet': { req: RedisJsonPathRequest; res: RedisJsonValue | null };
    'redis.jsonSet': { req: RedisJsonSetRequest; res: RedisEditResult };
    'redis.jsonDel': { req: RedisJsonDelRequest; res: RedisEditResult };
    'redis.searchIndexes': { req: { database: number }; res: string[] };
    'redis.searchInfo': { req: RedisSearchIndexRequest; res: RedisSearchIndexInfo };
    'redis.searchQuery': { req: RedisSearchQueryRequest; res: RedisSearchQueryResult };
  }

  interface DialectStreams {
    'redis.pubsub': { req: RedisPubSubOpenRequest; item: RedisPubSubMessage };
    'redis.streamTail': { req: RedisStreamTailOpenRequest; item: RedisStreamTailEntry };
  }
}

/** Redis has 16 databases by default and allows more by config; a cluster only db0. */
const MAX_DATABASE = 1_000_000;
/** Canonical base64: whole 4-character groups, padding only at the end (what `Buffer#toString('base64')` writes). */
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const DECIMAL = /^\d{1,20}$/;
const STREAM_ID = /^\d{1,20}-\d{1,20}$/;
/** A list or sorted-set offset: a safe integer, so `Number` reads it exactly. */
const OFFSET = /^\d{1,15}$/;
const SCAN_TYPE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_MATCH_LENGTH = 4096;
/** A key is at most 512 MB in Redis; an address over IPC is bounded far lower. */
const MAX_KEY_BASE64_LENGTH = 1024 * 1024;

/** A request main refuses before it reaches the worker. */
export function invalidRedisRequest(what: string): Error {
  return Object.assign(new Error(`Invalid Redis request: ${what}.`), { code: 'EINVAL' });
}

const invalid = invalidRedisRequest;

function intIn(value: unknown, min: number, max: number, what: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw invalid(`${what} must be an integer from ${min} to ${max}`);
  }
  return value;
}

function base64Key(value: unknown, what = 'key'): string {
  if (typeof value !== 'string' || value.length > MAX_KEY_BASE64_LENGTH || !BASE64.test(value)) {
    throw invalid(`${what} must be base64 bytes`);
  }
  return value;
}

function scanCursor(value: unknown): RedisScanCursor | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw invalid('cursor must map node ids to cursors');
  const cursor: Record<string, string> = {};
  for (const [node, position] of Object.entries(value)) {
    if (typeof position !== 'string' || !DECIMAL.test(position)) {
      throw invalid('a SCAN cursor must be a decimal string');
    }
    cursor[node] = position;
  }
  return cursor;
}

function record(req: unknown): Record<string, unknown> {
  if (!isRecord(req)) throw invalid('the request must be an object');
  return req;
}

export function parseScanRequest(req: unknown): RedisScanRequest {
  const r = record(req);
  if (r.match !== undefined && (typeof r.match !== 'string' || r.match.length > MAX_MATCH_LENGTH)) {
    throw invalid('match must be a glob pattern');
  }
  if (r.type !== undefined && (typeof r.type !== 'string' || !SCAN_TYPE.test(r.type))) {
    throw invalid('type must be a Redis type name');
  }
  return {
    database: intIn(r.database, 0, MAX_DATABASE, 'database'),
    ...(r.match !== undefined && { match: r.match }),
    ...(r.type !== undefined && { type: r.type }),
    ...(r.cursor !== undefined && { cursor: scanCursor(r.cursor) }),
    ...(r.pageKeys !== undefined && {
      pageKeys: intIn(r.pageKeys, 1, REDIS_KEY_LOAD_LIMIT, 'pageKeys')
    }),
    ...(r.budgetMs !== undefined && { budgetMs: intIn(r.budgetMs, 10, 5000, 'budgetMs') })
  };
}

export function parseKeyRequest(req: unknown): RedisKeyRequest {
  const r = record(req);
  return { database: intIn(r.database, 0, MAX_DATABASE, 'database'), key: base64Key(r.key) };
}

export function parseKeyTypesRequest(req: unknown): RedisKeyTypesRequest {
  const r = record(req);
  if (!Array.isArray(r.keys) || r.keys.length > REDIS_KEY_TYPES_MAX) {
    throw invalid(`keys must be a list of at most ${REDIS_KEY_TYPES_MAX}`);
  }
  return {
    database: intIn(r.database, 0, MAX_DATABASE, 'database'),
    keys: r.keys.map(key => base64Key(key))
  };
}

export function parseReadValueRequest(req: unknown): RedisReadValueRequest {
  const r = record(req);
  if (
    r.cursor !== undefined &&
    (typeof r.cursor !== 'string' || !(DECIMAL.test(r.cursor) || STREAM_ID.test(r.cursor)))
  ) {
    throw invalid('cursor must be a decimal cursor, an offset or a stream id');
  }
  return {
    ...parseKeyRequest(r),
    ...(r.cursor !== undefined && { cursor: r.cursor }),
    ...(r.count !== undefined && {
      count: intIn(r.count, 1, REDIS_VALUE_PAGE_MAX, 'count')
    })
  };
}

/** How a page of each value type continues: a `*SCAN` cursor, an offset, or the last stream id read. */
export type RedisValueCursorKind = 'scan' | 'offset' | 'stream-id';

const VALUE_CURSOR: Readonly<Record<RedisValueCursorKind, { shape: RegExp; what: string }>> = {
  scan: { shape: DECIMAL, what: 'a decimal SCAN cursor' },
  offset: { shape: OFFSET, what: 'a non-negative offset' },
  'stream-id': { shape: STREAM_ID, what: 'a stream id' }
};

/**
 * The cursor of a value page, checked against the shape its type uses (the request is checked before the key's type is
 * known); an offset comes back as a number, exact since it is a safe integer.
 */
export function valueCursor(kind: 'offset', cursor: string | undefined): number;
export function valueCursor(
  kind: 'scan' | 'stream-id',
  cursor: string | undefined
): string | undefined;
export function valueCursor(
  kind: RedisValueCursorKind,
  cursor: string | undefined
): number | string | undefined;
export function valueCursor(
  kind: RedisValueCursorKind,
  cursor: string | undefined
): number | string | undefined {
  if (cursor !== undefined && !VALUE_CURSOR[kind].shape.test(cursor)) {
    throw invalid(`this key's cursor must be ${VALUE_CURSOR[kind].what}`);
  }
  if (kind === 'offset') return cursor === undefined ? 0 : Number(cursor);
  return cursor;
}
