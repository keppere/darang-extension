// ──────────────────────────────────────────────
// RedisAdapter — RedisJSON and Search. Features come from `COMMAND INFO`
// (decision Q6). JSON writes are edits of `saveKey` (`RedisAdapter.edits.ts`).
// Search indexes live in database 0.
// ──────────────────────────────────────────────

import { redisError } from '@ext/dialect-redis/shared';
import {
  NO_REDIS_MODULE_FEATURES,
  REDIS_JSON_MAX_BYTES,
  REDIS_MODULE_COMMANDS,
  type RedisJsonPathRequest,
  type RedisJsonValue,
  type RedisModuleFeature,
  type RedisModuleFeatures,
  type RedisSearchIndexInfo,
  type RedisSearchIndexRequest,
  type RedisSearchQueryRequest,
  type RedisSearchQueryResult
} from '@ext/dialect-redis/shared/redisModules';
import { FT_KEY_FIELD, ftSearchRows } from '@ext/dialect-redis/shared/redisFtMapper';
import { formatRedisCell } from '@ext/dialect-redis/shared/redisReplyMapper';
import type { RedisAdapterCore } from './RedisAdapter.core';
import { fromBase64Key, replyBytes, replyText, toRedisBytes } from './redisBytes';
import { sendBinarySafe, sendOptional } from './redisCommand';
import { CONSOLE_TYPE_MAPPING } from './RedisAdapter.query';

export interface RedisAdapterModulesMixin {
  moduleFeatures(signal: AbortSignal): Promise<RedisModuleFeatures>;
  jsonGet(req: RedisJsonPathRequest, signal: AbortSignal): Promise<RedisJsonValue | null>;
  searchIndexes(req: { database: number }, signal: AbortSignal): Promise<string[]>;
  searchIndexInfo(req: RedisSearchIndexRequest, signal: AbortSignal): Promise<RedisSearchIndexInfo>;
  searchQuery(req: RedisSearchQueryRequest, signal: AbortSignal): Promise<RedisSearchQueryResult>;
}

const text = (value: unknown) => (value === null || value === undefined ? null : replyText(value));

/** A flat `[name, value, …]` reply (RESP2, and RESP3 maps under the binary-safe mapping) as a lookup. */
function lookup(reply: unknown): Map<string, unknown> {
  const out = new Map<string, unknown>();
  if (!Array.isArray(reply)) return out;
  for (let i = 0; i + 1 < reply.length; i += 2) out.set(replyText(reply[i]), reply[i + 1]);
  return out;
}

/** `COMMAND INFO` of the feature commands, in `REDIS_MODULE_COMMANDS` order: a missing command answers nil. */
export function readModuleFeatures(reply: unknown): RedisModuleFeatures {
  const present = Array.isArray(reply)
    ? reply.map(entry => Array.isArray(entry) && entry.length > 0)
    : [];
  return Object.fromEntries(
    (Object.keys(REDIS_MODULE_COMMANDS) as RedisModuleFeature[]).map((feature, i) => [
      feature,
      present[i] === true
    ])
  ) as RedisModuleFeatures;
}

/** Reads `FT.INFO`: the definition, the attributes and the document count. */
export function readSearchIndexInfo(name: string, reply: unknown): RedisSearchIndexInfo {
  const info = lookup(reply);
  const definition = lookup(info.get('index_definition'));
  const prefixes = definition.get('prefixes');
  const attributes = info.get('attributes') ?? info.get('fields');
  return {
    name,
    keyType: text(definition.get('key_type')) ?? 'HASH',
    prefixes: Array.isArray(prefixes) ? prefixes.map(replyText) : [],
    fields: (Array.isArray(attributes) ? attributes : []).map(attribute => {
      const row = lookup(attribute);
      const identifier = text(row.get('identifier')) ?? text(row.get('attribute')) ?? '';
      const alias = text(row.get('attribute'));
      return {
        name: identifier,
        alias: alias && alias !== identifier ? alias : null,
        type: text(row.get('type')) ?? ''
      };
    }),
    numDocs: text(info.get('num_docs')) ?? '0',
    percentIndexed:
      text(info.get('percent_indexed')) ?? text(info.get('backfill_complete_percent')),
    indexingFailures: text(info.get('hash_indexing_failures'))
  };
}

/** A document's memory can be several times its JSON text; past this many times the limit, it is refused unread. */
const JSON_MEMORY_FACTOR = 4;

function tooLarge(): Error {
  return redisError(
    'REDIS_TOO_LARGE',
    `This JSON document is over ${REDIS_JSON_MAX_BYTES / 1024 / 1024} MB. Read a narrower path, or use the console.`
  );
}

export const redisAdapterModulesMixin: RedisAdapterModulesMixin & ThisType<RedisAdapterCore> = {
  async moduleFeatures(signal) {
    const client = await this.getMetadataClient(this.getPrimaryDb());
    signal.throwIfAborted();
    const names = Object.values(REDIS_MODULE_COMMANDS);
    let reply: unknown;
    try {
      reply = await sendBinarySafe(client, ['COMMAND', 'INFO', ...names]);
    } catch {
      // A server or ACL that refuses COMMAND INFO: no module actions rather than guessing.
      return NO_REDIS_MODULE_FEATURES;
    }
    return readModuleFeatures(reply);
  },

  async jsonGet(req, signal) {
    const client = await this.getMetadataClient(req.database);
    signal.throwIfAborted();
    const key = fromBase64Key(req.key);
    // A key far past the editor's limit is refused before its text crosses the wire (MEMORY USAGE may be refused by
    // an ACL: then only the check after the read applies).
    const usage = await sendOptional(client, ['MEMORY', 'USAGE', key, 'SAMPLES', '0']);
    if (usage !== null && Number(replyText(usage)) > REDIS_JSON_MAX_BYTES * JSON_MEMORY_FACTOR)
      throw tooLarge();
    const reply = await sendBinarySafe(client, ['JSON.GET', key, req.path]);
    if (reply === null || reply === undefined) return null;
    const json = replyText(reply);
    if (Buffer.byteLength(json) > REDIS_JSON_MAX_BYTES) throw tooLarge();
    return { path: req.path, json };
  },

  async searchIndexes(req, signal) {
    if (req.database !== 0) return [];
    const client = await this.getMetadataClient(0);
    signal.throwIfAborted();
    const reply = await sendBinarySafe(client, ['FT._LIST']);
    return (Array.isArray(reply) ? reply.map(replyText) : []).sort();
  },

  async searchIndexInfo(req, signal) {
    const client = await this.getMetadataClient(0);
    signal.throwIfAborted();
    return readSearchIndexInfo(req.index, await sendBinarySafe(client, ['FT.INFO', req.index]));
  },

  async searchQuery(req, signal) {
    const client = await this.getMetadataClient(0);
    signal.throwIfAborted();
    const { sortBy, fields } = req;
    const args = [
      'FT.SEARCH',
      req.index,
      req.query,
      ...(fields ? ['RETURN', String(fields.length), ...fields] : []),
      ...(sortBy ? ['SORTBY', sortBy.field, sortBy.direction] : []),
      'LIMIT',
      String(req.offset),
      String(req.count)
    ];
    const reply = await client.sendCommand(args, { typeMapping: CONSOLE_TYPE_MAPPING });
    const { columns, rows, total } = ftSearchRows(reply, args);
    const fieldColumns = columns.filter(column => column !== 'key');
    const fieldName = (column: string) => (column === FT_KEY_FIELD ? 'key' : column);
    return {
      columns: fieldColumns.map(fieldName),
      rows: rows.map(row => ({
        key: toRedisBytes(replyBytes(row.key)),
        fields: Object.fromEntries(
          fieldColumns.flatMap(column =>
            row[column] === undefined ? [] : [[fieldName(column), formatRedisCell(row[column])]]
          )
        )
      })),
      total
    };
  }
};
