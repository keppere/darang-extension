// ──────────────────────────────────────────────
// RedisAdapter — RedisJSON and Search. Features come from `COMMAND INFO`
// (decision Q6). JSON writes go through the R4 edit plan: `WATCH`, the value at the path compared with what the
// editor loaded, then `MULTI … EXEC`, on a leased client; they are declared writes and pass the D5 guard.
// Search indexes live in database 0.
// ──────────────────────────────────────────────

import { redisError } from '@ext/dialect-redis/shared';
import {
  NO_REDIS_MODULE_FEATURES,
  REDIS_JSON_MAX_BYTES,
  REDIS_JSON_TYPE,
  REDIS_MODULE_COMMANDS,
  type RedisJsonDelRequest,
  type RedisJsonPathRequest,
  type RedisJsonSetRequest,
  type RedisJsonValue,
  type RedisModuleFeature,
  type RedisModuleFeatures,
  type RedisSearchIndexInfo,
  type RedisSearchIndexRequest,
  type RedisSearchQueryRequest,
  type RedisSearchQueryResult
} from '@ext/dialect-redis/shared/redisModules';
import { ftAggregateRows, ftSearchRows } from '@ext/dialect-redis/shared/redisFtMapper';
import { formatRedisCell } from '@ext/dialect-redis/shared/redisReplyMapper';
import type { RedisEditResult } from '@ext/dialect-redis/shared/redisEdits';
import type { RedisAdapterCore } from './RedisAdapter.core';
import { runEditPlan, type EditHelpers } from './RedisAdapter.edits';
import { fromBase64Key, replyText } from './redisBytes';
import { sendBinarySafe, sendOptional } from './redisCommand';
import type { RedisEditPlan } from './redisEditPlan';
import { CONSOLE_TYPE_MAPPING } from './RedisAdapter.query';

/** The search reply's rows are capped like a console reply. */
const SEARCH_MAX_ROWS = 1_000;

export interface RedisAdapterModulesMixin {
  moduleFeatures(signal: AbortSignal): Promise<RedisModuleFeatures>;
  jsonGet(req: RedisJsonPathRequest, signal: AbortSignal): Promise<RedisJsonValue | null>;
  jsonSet(req: RedisJsonSetRequest, signal: AbortSignal): Promise<RedisEditResult>;
  jsonDel(req: RedisJsonDelRequest, signal: AbortSignal): Promise<RedisEditResult>;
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

function jsonPlan(
  req: RedisJsonPathRequest & { expected: string },
  write: string[]
): RedisEditPlan {
  const key = fromBase64Key(req.key);
  return {
    checks: [
      { read: ['TYPE', key], holds: reply => replyText(reply) === REDIS_JSON_TYPE },
      {
        read: ['JSON.GET', key, req.path],
        holds: reply => reply !== null && replyText(reply) === req.expected
      }
    ],
    writes: () => [[write[0]!, key, ...write.slice(1)]]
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

type ModulesThis = RedisAdapterCore & EditHelpers;

export const redisAdapterModulesMixin: RedisAdapterModulesMixin & ThisType<ModulesThis> = {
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

  async jsonSet(req, signal) {
    const plan = jsonPlan(req, ['JSON.SET', req.path, req.value]);
    this.guardWrites(plan.writes([]));
    await this.withEditClient(req.database, client =>
      runEditPlan(client, fromBase64Key(req.key), plan, 'edit', signal)
    );
    return { applied: true };
  },

  async jsonDel(req, signal) {
    const plan = jsonPlan(req, ['JSON.DEL', req.path]);
    this.guardWrites(plan.writes([]));
    await this.withEditClient(req.database, client =>
      runEditPlan(client, fromBase64Key(req.key), plan, 'edit', signal)
    );
    return { applied: true };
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
    const command = req.mode === 'search' ? 'FT.SEARCH' : 'FT.AGGREGATE';
    const args = [command, req.index, req.query, ...req.args];
    const reply = await client.sendCommand(args, { typeMapping: CONSOLE_TYPE_MAPPING });
    const mapped = req.mode === 'search' ? ftSearchRows(reply, args) : ftAggregateRows(reply, args);
    return {
      columns: mapped.columns,
      rows: mapped.rows
        .slice(0, SEARCH_MAX_ROWS)
        .map(row =>
          Object.fromEntries(mapped.columns.map(column => [column, formatRedisCell(row[column])]))
        ),
      total: mapped.total
    };
  }
};
