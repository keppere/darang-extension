// ──────────────────────────────────────────────
// RedisAdapter — the key browser's reads: paged SCAN and key metadata, on the
// database's own metadata client (D3a), binary-safe.
// ──────────────────────────────────────────────

import {
  REDIS_SCAN_COUNT,
  REDIS_STANDALONE_NODE,
  type RedisKeyInfo,
  type RedisKeyRequest,
  type RedisKeyTypesRequest,
  type RedisScanPage,
  type RedisScanRequest
} from '@ext/dialect-redis/shared/redisKeys';
import type { RedisAdapterCore } from './RedisAdapter.core';
import { fromBase64Key, replyBytes, replyText } from './redisBytes';
import { BINARY_SAFE_TYPE_MAPPING, sendBinarySafe, sendOptional } from './redisCommand';
import { alignClusterCursor, scanPage, type ScanNodeReply } from './redisScan';
import { RedisClusterClient } from './redisCluster';
import { log as rootLog } from '@host/worker/log';
import { sleep } from '@shared/utils/async';
import { redisError } from '@ext/dialect-redis/shared';
import { errorCode, errorMessage } from '@shared/utils/errors';

const log = rootLog.child('redis-keys');

/** The command that gives a key's length, by `TYPE`. */
const LENGTH_COMMAND: Readonly<Record<string, string>> = {
  string: 'STRLEN',
  hash: 'HLEN',
  list: 'LLEN',
  set: 'SCARD',
  zset: 'ZCARD',
  stream: 'XLEN'
};

function parseScanReply(reply: unknown): ScanNodeReply {
  if (!Array.isArray(reply) || reply.length !== 2 || !Array.isArray(reply[1])) {
    throw new Error('SCAN returned an unexpected reply.');
  }
  return { cursor: replyText(reply[0]), keys: reply[1].map(replyBytes) };
}

/** A node failure or a moved slot: worth re-reading the slot map and scanning that shard again. */
function isTopologyError(err: unknown): boolean {
  const code = errorCode(err);
  return (
    code === 'CLUSTERDOWN' ||
    code === 'TRYAGAIN' ||
    code === 'MOVED' ||
    code === 'SOCKET_CLOSED_UNEXPECTEDLY' ||
    code === 'ECONNREFUSED' ||
    code === 'ECONNRESET' ||
    code === 'CONNECTION_TIMEOUT' ||
    /closed|connect|socket/i.test(errorMessage(err))
  );
}

const CLUSTER_SCAN_ATTEMPTS = 3;

/**
 * D7: SCAN on every master. The cursor names each shard by its first slot and its master's address; a shard whose
 * master changed since the last page (a failover) starts again from 0, and the page says so. A node that fails during
 * the page makes the slot map be read again and the page retried.
 */
async function scanCluster(
  client: RedisClusterClient,
  req: RedisScanRequest,
  filters: string[],
  signal: AbortSignal
): Promise<RedisScanPage> {
  let restarted: string[] = [];
  for (let attempt = 1; ; attempt++) {
    const shards = client.shards();
    const aligned = alignClusterCursor(
      shards.map(shard => shard.nodeId),
      req.cursor
    );
    restarted = [...new Set([...restarted, ...aligned.restarted])];
    const byId = new Map(shards.map(shard => [shard.nodeId, shard.node]));
    try {
      const page = await scanPage({
        nodes: shards.map(shard => shard.nodeId),
        cursor: aligned.cursor,
        pageKeys: req.pageKeys,
        budgetMs: req.budgetMs,
        signal,
        scan: async (nodeId, cursor) => {
          const node = byId.get(nodeId);
          if (!node) throw new Error('The cluster changed while scanning.');
          return parseScanReply(
            await client.sendToNode(node, ['SCAN', cursor, ...filters], {
              typeMapping: BINARY_SAFE_TYPE_MAPPING
            })
          );
        }
      });
      return restarted.length > 0 ? { ...page, restartedNodes: restarted.length } : page;
    } catch (err) {
      if (signal.aborted || !isTopologyError(err)) throw err;
      if (attempt >= CLUSTER_SCAN_ATTEMPTS) {
        throw redisError(
          'REDIS_CLUSTER_CHANGING',
          "A cluster node stopped answering while scanning. Load more again once the cluster has failed over; that node's keys are then scanned again."
        );
      }
      log.debug('cluster SCAN hit a topology change; rereading the slot map', { attempt });
      await client.rediscover();
      await sleep(250 * attempt, signal);
      // The shard that failed has a new master now: its cursor no longer matches and restarts.
    }
  }
}

function textOrNull(reply: unknown): string | null {
  return reply === null || reply === undefined ? null : replyText(reply);
}

export interface RedisAdapterKeysMixin {
  scanKeys(req: RedisScanRequest, signal: AbortSignal): Promise<RedisScanPage>;
  keyInfo(req: RedisKeyRequest, signal: AbortSignal): Promise<RedisKeyInfo>;
  keyTypes(req: RedisKeyTypesRequest, signal: AbortSignal): Promise<string[]>;
}

export const redisAdapterKeysMixin: RedisAdapterKeysMixin & ThisType<RedisAdapterCore> = {
  async scanKeys(req, signal) {
    const client = await this.getMetadataClient(req.database);
    const filters = [
      ...(req.match !== undefined ? ['MATCH', req.match] : []),
      ...(req.type !== undefined ? ['TYPE', req.type] : []),
      'COUNT',
      String(REDIS_SCAN_COUNT)
    ];
    if (client instanceof RedisClusterClient) return scanCluster(client, req, filters, signal);
    return scanPage({
      nodes: [REDIS_STANDALONE_NODE],
      cursor: req.cursor,
      pageKeys: req.pageKeys,
      budgetMs: req.budgetMs,
      signal,
      scan: async (_node, cursor) =>
        parseScanReply(await sendBinarySafe(client, ['SCAN', cursor, ...filters]))
    });
  },

  async keyInfo(req, signal) {
    const client = await this.getMetadataClient(req.database);
    signal.throwIfAborted();
    const key = fromBase64Key(req.key);
    const [type, ttl, memory, encoding] = await Promise.all([
      sendBinarySafe(client, ['TYPE', key]),
      sendBinarySafe(client, ['PTTL', key]),
      sendOptional(client, ['MEMORY', 'USAGE', key]),
      sendOptional(client, ['OBJECT', 'ENCODING', key])
    ]);
    signal.throwIfAborted();
    const typeName = replyText(type);
    const lengthCommand = Object.hasOwn(LENGTH_COMMAND, typeName)
      ? LENGTH_COMMAND[typeName]
      : undefined;
    const length = lengthCommand ? await sendBinarySafe(client, [lengthCommand, key]) : null;
    return {
      type: typeName,
      ttlMs: replyText(ttl),
      memoryBytes: textOrNull(memory),
      encoding: textOrNull(encoding),
      length: textOrNull(length)
    };
  },

  async keyTypes(req, signal) {
    const client = await this.getMetadataClient(req.database);
    signal.throwIfAborted();
    // Concurrent commands on one client go out as one pipeline.
    const types = await Promise.all(
      req.keys.map(key => sendBinarySafe(client, ['TYPE', fromBase64Key(key)]))
    );
    return types.map(replyText);
  }
};
