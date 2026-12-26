// ──────────────────────────────────────────────
// Cluster mode: node-redis `createCluster` behind the adapter's
// `ManagedRedisClient` contract, so the D3a roles (metadata, console, edit, subscriber) work unchanged. Each role is
// its own cluster instance (`duplicate`), so its per-node connections keep their own state.
//
// Routing: each command goes to the master of its first key's slot (`routingKey`). A transaction stays on one node:
// `WATCH key` pins it, and a `MULTI` with no pin waits for its first keyed command to choose the node. Keyless
// commands that only make sense for the whole cluster fan out to every master (DBSIZE sums, KEYS joins, INFO is
// labelled by node, FLUSHDB runs on each); a console SCAN is refused (the key browser scans every master).
// ──────────────────────────────────────────────

import * as fs from 'node:fs';
import { createCluster, type RedisClusterOptions, type TypeMapping } from 'redis';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { log as rootLog } from '@host/worker/log';
import { errorCode } from '@shared/utils/errors';
import {
  DEFAULT_REDIS_PORT,
  normalizeRedisError,
  parseRedisAddressMap,
  parseRedisDbIndex,
  parseRedisNodeList,
  redisError,
  redisNodeKey,
  type RedisNode
} from '@ext/dialect-redis/shared';
import type { ManagedRedisClient, RedisPubSubBufferListener } from './RedisAdapter.core';
import { nodeSocketTemplate } from './redisSentinel';
import { redisHost } from './redisSocketOptions';

const log = rootLog.child('redis-cluster');

export const REDIS_CLUSTER_SLOTS = 16_384;

const TUNNEL_REFUSED =
  'Cluster mode reaches every node directly, so it cannot go through an SSH or Kubernetes tunnel yet. ' +
  'Remove the tunnel, or connect to one node in Standalone mode.';

/** Refuses a cluster connection that would go through a tunnel (plan decision Q3; follow-up #491). */
export function assertClusterReachableDirectly(config: ConnectionConfig): void {
  if (config.sshTunnel?.hostId || config.kubeTunnel?.clusterId || config.tunnelSocketPath) {
    throw redisError('REDIS_CLUSTER_TUNNEL', TUNNEL_REFUSED);
  }
}

/** A cluster serves db0 only. */
export function assertClusterDatabase(database: number): void {
  if (database !== 0) {
    throw redisError(
      'REDIS_CLUSTER_DB',
      `A Redis cluster has only database 0, so db${database} cannot be opened.`
    );
  }
}

/** The node createCluster names as `host:port` (an IPv6 host unbracketed). */
function nodeFromAddress(address: string): RedisNode {
  const at = address.lastIndexOf(':');
  return {
    host: address.slice(0, at).replace(/^\[|\]$/g, ''),
    port: Number(address.slice(at + 1))
  };
}

/** createCluster options from a Cluster-mode connection: Host/Port and the extra seeds, one login, the address map. */
export function buildRedisClusterOptions(
  config: ConnectionConfig,
  password: string,
  resp: 2 | 3,
  readFile: (filePath: string) => Buffer = p => fs.readFileSync(p)
): RedisClusterOptions {
  if (config.database && parseRedisDbIndex(config.database) !== 0) {
    assertClusterDatabase(parseRedisDbIndex(config.database));
  }
  const options = config.redisOptions ?? {};
  const seeds: RedisNode[] = [
    { host: redisHost(config), port: config.port || DEFAULT_REDIS_PORT },
    ...parseRedisNodeList(options.clusterNodes, DEFAULT_REDIS_PORT)
  ];
  const addressMap = parseRedisAddressMap(options.addressMap);
  const socket = nodeSocketTemplate(config, readFile);
  const username = config.user?.trim() || undefined;
  return {
    rootNodes: seeds.map(node => ({ socket: { ...socket, host: node.host, port: node.port } })),
    defaults: {
      socket: socket && { ...socket },
      ...(username ? { username } : {}),
      ...(password ? { password } : {})
    },
    RESP: resp,
    ...(resp === 3 ? { unstableResp3: true } : {}),
    // Announced (inside Docker/NAT) → reachable from here; an address the map does not name is used as is.
    nodeAddressMap: address => addressMap.get(redisNodeKey(nodeFromAddress(address))),
    // Each role is a cluster of its own: connect lazily to the nodes it actually uses.
    minimizeConnections: true,
    useReplicas: false,
    maxCommandRedirections: 8
  } as RedisClusterOptions;
}

// ── routing ──

/** Commands with no key: they go to any master (or fan out, below). */
const KEYLESS = new Set([
  'ACL',
  'ASKING',
  'AUTH',
  'BGREWRITEAOF',
  'BGSAVE',
  'CLIENT',
  'CLUSTER',
  'COMMAND',
  'CONFIG',
  'DBSIZE',
  'DEBUG',
  'DISCARD',
  'ECHO',
  'EXEC',
  'FAILOVER',
  'FLUSHALL',
  'FLUSHDB',
  'FUNCTION',
  'HELLO',
  'INFO',
  'KEYS',
  'LASTSAVE',
  'LATENCY',
  'LOLWUT',
  'MODULE',
  'MONITOR',
  'MULTI',
  'PING',
  'PUBLISH',
  'PUBSUB',
  'QUIT',
  'RANDOMKEY',
  'READONLY',
  'READWRITE',
  'REPLICAOF',
  'RESET',
  'ROLE',
  'SAVE',
  'SCAN',
  'SCRIPT',
  'SELECT',
  'SHUTDOWN',
  'SLAVEOF',
  'SLOWLOG',
  'SWAPDB',
  'TIME',
  'UNWATCH',
  'WAIT',
  'WAITAOF'
]);

/** `cmd numkeys key …` at this numkeys position. */
const NUMKEYS_AT: Readonly<Record<string, number>> = {
  EVAL: 2,
  EVALSHA: 2,
  EVAL_RO: 2,
  EVALSHA_RO: 2,
  FCALL: 2,
  FCALL_RO: 2,
  LMPOP: 1,
  ZMPOP: 1,
  SINTERCARD: 1,
  ZINTERCARD: 1,
  ZDIFF: 1,
  ZINTER: 1,
  ZUNION: 1,
  BLMPOP: 2,
  BZMPOP: 2
};

/** Container commands whose subcommand is followed by the key. */
const KEY_AFTER_SUBCOMMAND = new Set(['XINFO', 'XGROUP', 'OBJECT']);

const upper = (arg: string | Buffer | undefined) =>
  arg === undefined ? '' : (typeof arg === 'string' ? arg : arg.toString('latin1')).toUpperCase();

/** The key that picks a command's node, or undefined for a keyless command. */
export function routingKey(args: ReadonlyArray<string | Buffer>): string | Buffer | undefined {
  const head = upper(args[0]);
  if (KEYLESS.has(head) || head.startsWith('FT.') || args.length < 2) return undefined;
  if (head === 'XREAD' || head === 'XREADGROUP') {
    const at = args.findIndex(arg => upper(arg) === 'STREAMS');
    return at >= 0 ? args[at + 1] : undefined;
  }
  if (KEY_AFTER_SUBCOMMAND.has(head)) return args.length > 2 ? args[2] : undefined;
  if (head === 'MEMORY') return upper(args[1]) === 'USAGE' ? args[2] : undefined;
  if (head === 'BITOP') return args[2];
  if (Object.hasOwn(NUMKEYS_AT, head)) {
    const at = NUMKEYS_AT[head];
    const count = Number(upper(args[at]));
    return Number.isInteger(count) && count > 0 ? args[at + 1] : undefined;
  }
  return args[1];
}

/** Clearer words for the errors only a cluster gives; the code stays, so callers can still tell them apart. */
export function clusterError(err: unknown): Error {
  const normalized = normalizeRedisError(err);
  switch (errorCode(normalized)) {
    case 'CROSSSLOT':
      return redisError(
        'CROSSSLOT',
        'In a cluster, the keys of one command must be in the same hash slot. Give them a shared {hash tag}.'
      );
    case 'CLUSTERDOWN':
      return redisError(
        'CLUSTERDOWN',
        'The cluster is down: not every hash slot is served right now. Try again once it recovers.'
      );
    default:
      return normalized;
  }
}

// ── the client ──

/** What the adapter uses of a node-redis cluster (and what tests fake). */
export interface RedisClusterHandle {
  readonly isOpen: boolean;
  connect(): Promise<unknown>;
  close(): Promise<void>;
  destroy(): void;
  sendCommand(
    firstKey: string | Buffer | undefined,
    isReadonly: boolean | undefined,
    args: ReadonlyArray<string | Buffer>,
    options?: { typeMapping?: TypeMapping }
  ): Promise<unknown>;
  readonly slots: ReadonlyArray<{ master: ClusterNodeHandle }>;
  readonly masters: ReadonlyArray<ClusterNodeHandle>;
  nodeClient(node: ClusterNodeHandle): Promise<NodeClient>;
  getSlotMaster(slot: number): ClusterNodeHandle;
  readonly _slots: { rediscover(startWith: NodeClient): Promise<void> };
  subscribe(
    channels: string[],
    listener: RedisPubSubBufferListener,
    bufferMode: true
  ): Promise<void>;
  unsubscribe(channels: string[]): Promise<void>;
  pSubscribe(
    patterns: string[],
    listener: RedisPubSubBufferListener,
    bufferMode: true
  ): Promise<void>;
  pUnsubscribe(patterns: string[]): Promise<void>;
  sSubscribe(
    channels: string[],
    listener: RedisPubSubBufferListener,
    bufferMode: true
  ): Promise<void>;
  sUnsubscribe(channels: string[]): Promise<void>;
  duplicate(): RedisClusterHandle;
  on(event: 'error', listener: (err: unknown) => void): unknown;
}

export interface ClusterNodeHandle {
  readonly id: string;
  readonly host: string;
  readonly port: number;
  readonly address: string;
}

interface NodeClient {
  readonly isOpen: boolean;
  sendCommand(
    args: ReadonlyArray<string | Buffer>,
    options?: { typeMapping?: TypeMapping }
  ): Promise<unknown>;
  info(section?: string): Promise<string>;
}

export type RedisClusterFactory = (options: RedisClusterOptions) => RedisClusterHandle;

export const defaultClusterFactory: RedisClusterFactory = options =>
  createCluster(options) as unknown as RedisClusterHandle;

/** One master and the first slot it serves: the stable name of its shard across a failover is the slot. */
export interface ClusterShardRef {
  /** `firstSlot@host:port`: the SCAN cursor's node id. A new address for the same slot means a new master. */
  readonly nodeId: string;
  readonly firstSlot: number;
  readonly node: ClusterNodeHandle;
}

const FAN_OUT = new Set(['DBSIZE', 'KEYS', 'FLUSHDB', 'FLUSHALL', 'INFO', 'RANDOMKEY']);

/** A node-redis cluster as a `ManagedRedisClient`: commands routed by key, transactions pinned to one node. */
/** `MEMORY STATS` fields that add up across masters; the ratios are worked out again from the sums. */
const ADDITIVE_MEMORY_STATS = new Set([
  'peak.allocated',
  'total.allocated',
  'startup.allocated',
  'replication.backlog',
  'clients.slaves',
  'clients.normal',
  'cluster.links',
  'aof.buffer',
  'lua.caches',
  'functions.caches',
  'overhead.total',
  'keys.count',
  'dataset.bytes',
  'net.input.bytes',
  'net.output.bytes'
]);

function statEntries(reply: unknown): [string, unknown][] {
  if (reply instanceof Map) return [...reply.entries()].map(([k, v]) => [String(k), v]);
  if (!Array.isArray(reply)) return [];
  const out: [string, unknown][] = [];
  for (let i = 0; i + 1 < reply.length; i += 2) out.push([String(reply[i]), reply[i + 1]]);
  return out;
}

/**
 * One `MEMORY STATS` for a cluster: the additive figures summed over the masters, the dataset share and bytes per
 * key worked out from the sums, the fragmentation the worst master's. In the first reply's shape (map or flat list).
 */
export function mergeMemoryStats(replies: readonly unknown[]): unknown {
  if (replies.length <= 1) return replies[0];
  const merged = new Map<string, unknown>(statEntries(replies[0]));
  const num = (value: unknown) => Number(typeof value === 'object' ? NaN : value);
  for (const reply of replies.slice(1)) {
    for (const [key, value] of statEntries(reply)) {
      const current = merged.get(key);
      if (
        ADDITIVE_MEMORY_STATS.has(key) &&
        Number.isFinite(num(current)) &&
        Number.isFinite(num(value))
      ) {
        merged.set(key, num(current) + num(value));
      } else if (key === 'fragmentation' && num(value) > num(current)) {
        merged.set(key, value);
      }
    }
  }
  const total = num(merged.get('total.allocated'));
  const startup = num(merged.get('startup.allocated'));
  const keys = num(merged.get('keys.count'));
  const dataset = num(merged.get('dataset.bytes'));
  if (Number.isFinite(total) && Number.isFinite(startup) && total > startup) {
    if (keys > 0) merged.set('keys.bytes-per-key', Math.round((total - startup) / keys));
    if (Number.isFinite(dataset))
      merged.set('dataset.percentage', (dataset * 100) / (total - startup));
  }
  return replies[0] instanceof Map ? merged : [...merged.entries()].flat();
}

export class RedisClusterClient implements ManagedRedisClient {
  /** The key a WATCH or a started MULTI is pinned to; null outside a transaction. */
  private pin: string | Buffer | null = null;
  /** A MULTI that waits for its first keyed command to know its node. */
  private multiPending = false;
  private inMulti = false;

  constructor(readonly cluster: RedisClusterHandle) {}

  get isOpen(): boolean {
    return this.cluster.isOpen;
  }

  connect(): Promise<unknown> {
    return this.cluster.connect();
  }

  close(): Promise<void> {
    return this.cluster.close();
  }

  destroy(): void {
    this.cluster.destroy();
  }

  async ping(): Promise<unknown> {
    return this.cluster.sendCommand(undefined, true, ['PING']);
  }

  /** INFO of one master (the one serving slot 0): the version and modules are the same on every node. */
  async info(section?: string): Promise<string> {
    const client = await this.cluster.nodeClient(this.cluster.getSlotMaster(0));
    return section ? client.info(section) : client.info();
  }

  /** Every master, with the first slot it serves, ordered by slot. */
  shards(): ClusterShardRef[] {
    const firstSlots = new Map<ClusterNodeHandle, number>();
    const slots = this.cluster.slots;
    for (let slot = 0; slot < slots.length; slot++) {
      const master = slots[slot]?.master;
      if (master && !firstSlots.has(master)) firstSlots.set(master, slot);
    }
    return [...firstSlots.entries()]
      .map(([node, firstSlot]) => ({
        nodeId: `${firstSlot}@${node.host}:${node.port}`,
        firstSlot,
        node
      }))
      .sort((a, b) => a.firstSlot - b.firstSlot);
  }

  /** Sends to one master, by node handle. */
  async sendToNode(
    node: ClusterNodeHandle,
    args: ReadonlyArray<string | Buffer>,
    options?: { typeMapping?: TypeMapping }
  ): Promise<unknown> {
    const client = await this.cluster.nodeClient(node);
    try {
      return await client.sendCommand(args, options);
    } catch (err) {
      throw clusterError(err);
    }
  }

  /**
   * Re-reads the slot map, starting from a master whose connection is still open (node-redis falls back to the seed
   * nodes when that one fails). Errors are left to the caller's retry: the map may have changed even when a read failed.
   */
  async rediscover(): Promise<void> {
    for (const node of [...this.cluster.masters]) {
      try {
        const client = await this.cluster.nodeClient(node);
        if (!client.isOpen) continue;
        await this.cluster._slots.rediscover(client);
        return;
      } catch (err) {
        log.debug('cluster rediscovery from one master failed', {
          error: String(errorCode(err) ?? 'error')
        });
      }
    }
  }

  async sendCommand(
    args: ReadonlyArray<string | Buffer>,
    options?: { typeMapping?: TypeMapping }
  ): Promise<unknown> {
    const head = upper(args[0]);
    try {
      const transaction = await this.transactionStep(head, args, options);
      if (transaction.handled) return transaction.reply;
      if (this.pin === null && FAN_OUT.has(head)) return await this.fanOut(head, args, options);
      if (this.pin === null && head === 'MEMORY' && upper(args[1]) === 'STATS') {
        const replies = await Promise.all(
          this.shards().map(shard => this.sendToNode(shard.node, args, options))
        );
        return mergeMemoryStats(replies);
      }
      if (head === 'SCAN' && this.pin === null) {
        throw redisError(
          'REDIS_CLUSTER_SCAN',
          'In a cluster SCAN pages one node at a time. Use the key browser, which scans every master.'
        );
      }
      return await this.cluster.sendCommand(this.pin ?? routingKey(args), false, args, options);
    } catch (err) {
      throw clusterError(err);
    }
  }

  /** WATCH pins, MULTI waits for a key or follows the pin, EXEC/DISCARD/UNWATCH end it on the pinned node. */
  private async transactionStep(
    head: string,
    args: ReadonlyArray<string | Buffer>,
    options: { typeMapping?: TypeMapping } | undefined
  ): Promise<{ handled: boolean; reply?: unknown }> {
    const send = (key: string | Buffer | undefined) =>
      this.cluster.sendCommand(key, false, args, options);
    switch (head) {
      case 'WATCH': {
        if (this.pin === null) this.pin = args[1] ?? null;
        return { handled: true, reply: await send(this.pin ?? undefined) };
      }
      case 'MULTI':
        if (this.pin === null) {
          this.multiPending = true;
          return { handled: true, reply: 'OK' };
        }
        this.inMulti = true;
        return { handled: true, reply: await send(this.pin) };
      case 'EXEC':
      case 'DISCARD': {
        if (this.multiPending) {
          this.multiPending = false;
          return { handled: true, reply: head === 'EXEC' ? [] : 'OK' };
        }
        const pin = this.pin;
        this.pin = null;
        this.inMulti = false;
        return { handled: true, reply: await send(pin ?? undefined) };
      }
      case 'UNWATCH': {
        const pin = this.pin;
        if (!this.inMulti) this.pin = null;
        return { handled: true, reply: await send(pin ?? undefined) };
      }
      default: {
        if (!this.multiPending) return { handled: false };
        const key = routingKey(args);
        if (key === undefined) {
          throw redisError(
            'REDIS_CLUSTER_MULTI',
            'In a cluster a transaction runs on one node: start it with a command on a key.'
          );
        }
        this.pin = key;
        this.multiPending = false;
        this.inMulti = true;
        await this.cluster.sendCommand(key, false, ['MULTI'], options);
        return { handled: true, reply: await send(key) };
      }
    }
  }

  /** A whole-cluster command: on every master, the replies combined. */
  private async fanOut(
    head: string,
    args: ReadonlyArray<string | Buffer>,
    options: { typeMapping?: TypeMapping } | undefined
  ): Promise<unknown> {
    const shards = this.shards();
    const replies = await Promise.all(
      shards.map(shard => this.sendToNode(shard.node, args, options))
    );
    switch (head) {
      case 'DBSIZE':
        return String(replies.reduce<bigint>((sum, reply) => sum + BigInt(String(reply)), 0n));
      case 'KEYS':
        return replies.flatMap(reply => (Array.isArray(reply) ? reply : []));
      case 'RANDOMKEY':
        return replies.find(reply => reply !== null && reply !== undefined) ?? null;
      case 'INFO':
        return shards
          .map(
            (shard, i) => `# Node ${shard.node.host}:${shard.node.port}\r\n${String(replies[i])}`
          )
          .join('\r\n');
      default:
        return 'OK';
    }
  }

  subscribe(
    channels: string | readonly string[],
    listener: RedisPubSubBufferListener,
    bufferMode: true
  ): Promise<void> {
    return this.cluster.subscribe(list(channels), listener, bufferMode);
  }

  unsubscribe(channels: string | readonly string[]): Promise<void> {
    return this.cluster.unsubscribe(list(channels));
  }

  pSubscribe(
    patterns: string | readonly string[],
    listener: RedisPubSubBufferListener,
    bufferMode: true
  ): Promise<void> {
    return this.cluster.pSubscribe(list(patterns), listener, bufferMode);
  }

  pUnsubscribe(patterns: string | readonly string[]): Promise<void> {
    return this.cluster.pUnsubscribe(list(patterns));
  }

  sSubscribe(
    channels: string | readonly string[],
    listener: RedisPubSubBufferListener,
    bufferMode: true
  ): Promise<void> {
    return this.cluster.sSubscribe(list(channels), listener, bufferMode);
  }

  sUnsubscribe(channels: string | readonly string[]): Promise<void> {
    return this.cluster.sUnsubscribe(list(channels));
  }

  /** Another cluster instance with its own node connections (a cluster has db0 only). */
  duplicate(overrides?: { database?: number }): ManagedRedisClient {
    if (overrides?.database !== undefined) assertClusterDatabase(overrides.database);
    return new RedisClusterClient(this.cluster.duplicate());
  }

  on(event: 'error', listener: (err: unknown) => void): unknown {
    return this.cluster.on(event, listener);
  }
}

function list(value: string | readonly string[]): string[] {
  return typeof value === 'string' ? [value] : [...value];
}

/** Opens a cluster on RESP3, or RESP2 when a node refuses `HELLO 3`. */
export async function openRedisCluster(
  config: ConnectionConfig,
  password: string,
  factory: RedisClusterFactory,
  shouldFallbackToResp2: (err: unknown) => boolean
): Promise<{ client: RedisClusterClient; resp: 2 | 3 }> {
  assertClusterReachableDirectly(config);
  for (const resp of [3, 2] as const) {
    const cluster = factory(buildRedisClusterOptions(config, password, resp));
    let lastError: unknown;
    cluster.on('error', err => {
      lastError = err;
      log.debug('Redis cluster error', {
        connectionId: config.id,
        error: String(errorCode(err) ?? 'error')
      });
    });
    try {
      await cluster.connect();
      return { client: new RedisClusterClient(cluster), resp };
    } catch (err) {
      // node-redis only says that no node could be used; what the last one answered is in its error event.
      const cause = lastError ?? err;
      try {
        cluster.destroy();
      } catch {
        // Already closed.
      }
      if (resp === 3 && shouldFallbackToResp2(cause)) continue;
      throw clusterError(cause);
    }
  }
  throw redisError('REDIS_NOT_CONNECTED', 'Could not connect to the cluster.');
}
