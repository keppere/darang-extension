// ──────────────────────────────────────────────
// RedisAdapter — the Cluster tab's read: `CLUSTER INFO` and
// `CLUSTER NODES` from one master, and each master's own INFO figures (memory, clients, ops/sec, keys).
// ──────────────────────────────────────────────

import { redisError } from '@ext/dialect-redis/shared';
import {
  parseClusterInfo,
  parseClusterNodes,
  withNodeInfo,
  type RedisClusterOverview
} from '@ext/dialect-redis/shared/redisCluster';
import type { RedisAdapterCore } from './RedisAdapter.core';
import { replyText } from './redisBytes';
import type { RedisClusterClient } from './redisCluster';

export interface RedisAdapterClusterMixin {
  clusterOverview(signal: AbortSignal): Promise<RedisClusterOverview>;
}

type ClusterThis = RedisAdapterCore & { clusterPrimary(): RedisClusterClient | null };

export const redisAdapterClusterMixin: RedisAdapterClusterMixin & ThisType<ClusterThis> = {
  async clusterOverview(signal) {
    const cluster = this.clusterPrimary();
    if (!cluster) {
      throw redisError('REDIS_NOT_CLUSTER', 'This connection is not in Cluster mode.');
    }
    const shards = cluster.shards();
    const first = shards[0];
    if (!first) throw redisError('CLUSTERDOWN', 'The cluster reports no master serving slots.');
    const [infoText, nodesText] = await Promise.all([
      cluster.sendToNode(first.node, ['CLUSTER', 'INFO']),
      cluster.sendToNode(first.node, ['CLUSTER', 'NODES'])
    ]);
    signal.throwIfAborted();
    const rows = parseClusterNodes(replyText(nodesText));
    // A master row is matched to its shard by first slot: the cluster announces addresses the map may translate.
    const shardBySlot = new Map(shards.map(shard => [shard.firstSlot, shard.node]));
    const nodes = await Promise.all(
      rows.map(async row => {
        const firstSlot = /^(\d+)/.exec(row.slots)?.[1];
        const node = firstSlot === undefined ? undefined : shardBySlot.get(Number(firstSlot));
        if (row.role !== 'master' || !node) return row;
        try {
          return withNodeInfo(row, replyText(await cluster.sendToNode(node, ['INFO'])));
        } catch {
          return row;
        }
      })
    );
    return { ...parseClusterInfo(replyText(infoText)), nodes };
  }
};
