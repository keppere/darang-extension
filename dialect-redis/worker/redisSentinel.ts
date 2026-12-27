// ──────────────────────────────────────────────
// Sentinel mode (R10): node-redis `createSentinel` watches the topology; the adapter's own D3a clients connect
// to the master it reports, mapped through the connection's address map.
//
// The watcher is used only to find the master and to hear about failovers (`topology-change` / MASTER_CHANGE).
// Every client the adapter hands out is a plain client to that master, so per-database, console, edit and
// subscriber clients keep their own state exactly as in standalone mode (CLAUDE.md driver rule 5).
// ──────────────────────────────────────────────

import * as fs from 'node:fs';
import { createSentinel, type RedisClientOptions } from 'redis';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { log as rootLog } from '@host/worker/log';
import { bestEffort } from '@shared/utils/async';
import { errorMessage } from '@shared/utils/errors';
import {
  DEFAULT_SENTINEL_PORT,
  explainSentinelLoginError,
  mapRedisNode,
  parseRedisAddressMap,
  parseRedisNode,
  parseRedisNodeList,
  redisConnectionMode,
  redisError,
  redisNodeKey,
  type RedisAddressMap,
  type RedisNode
} from '@ext/dialect-redis/shared';
import { buildRedisClientOptions, redisHost } from './redisSocketOptions';

const log = rootLog.child('redis-sentinel');

export type RedisSentinelOptions = Parameters<typeof createSentinel>[0];

/** What the adapter uses of a node-redis `RedisSentinel` (the watcher). */
export interface RedisSentinelWatcher {
  connect(): Promise<unknown>;
  on(
    event: 'topology-change',
    listener: (event: { type: string; node?: RedisNode }) => void
  ): unknown;
  on(event: 'error', listener: (err: unknown) => void): unknown;
  close(): Promise<void>;
  destroy(): Promise<void>;
}

export type RedisSentinelFactory = (options: RedisSentinelOptions) => RedisSentinelWatcher;

export const defaultSentinelFactory: RedisSentinelFactory = options => createSentinel(options);

/**
 * How many times the watcher re-reads the topology before connect gives up. node-redis defaults to 16, one second
 * apart and each failure written to stdout, which makes a wrong password or master name take ~16 s to report.
 * At 0 the first failure is reported; a failover under way at that moment says to try again.
 */
const CONNECT_REDISCOVERS = 0;

const TUNNEL_REFUSED =
  'Sentinel mode reaches every node directly, so it cannot go through an SSH or Kubernetes tunnel yet. ' +
  'Remove the tunnel, or connect to the master in Standalone mode.';

/** Refuses a Sentinel connection that would go through a tunnel (plan decision Q3; follow-up #491). */
export function assertSentinelReachableDirectly(config: ConnectionConfig): void {
  if (config.sshTunnel?.hostId || config.kubeTunnel?.clusterId || config.tunnelSocketPath) {
    throw redisError('REDIS_SENTINEL_TUNNEL', TUNNEL_REFUSED);
  }
}

/** Socket options every Sentinel- or Cluster-mode node client shares: TLS material and timeouts, no address of its own. */
export function nodeSocketTemplate(
  config: ConnectionConfig,
  readFile?: (filePath: string) => Buffer
): RedisClientOptions['socket'] {
  const { socket } = buildRedisClientOptions(config, '', { resp: 2, readFile });
  if (!socket) return undefined;
  const {
    host: _host,
    port: _port,
    servername: _servername,
    path: _path,
    ...shared
  } = socket as Record<string, unknown>;
  // The address (and the TLS name checked against it) is each node's own, filled in by createSentinel.
  return shared as RedisClientOptions['socket'];
}

export interface SentinelSettings {
  masterName: string;
  options: RedisSentinelOptions;
  addressMap: RedisAddressMap;
}

/** The node createSentinel names as `host:port` (an IPv6 host unbracketed, or bracketed when the user typed it so). */
function nodeFromAddress(address: string): RedisNode {
  const bracketed = address.startsWith('[') ? parseRedisNode(address, DEFAULT_SENTINEL_PORT) : null;
  if (bracketed) return bracketed;
  const at = address.lastIndexOf(':');
  return { host: address.slice(0, at), port: Number(address.slice(at + 1)) };
}

/**
 * Builds the watcher's options from a Sentinel-mode connection. Throws `REDIS_CONFIG` for a setting it cannot use.
 *
 * The watcher only talks to the Sentinel nodes: `masterPoolSize: 0` keeps it off the data nodes (MASTER_CHANGE is
 * still emitted), so the data login never reaches it and its pool needs no TLS name per node.
 */
export function buildRedisSentinelSettings(
  config: ConnectionConfig,
  readFile: (filePath: string) => Buffer = p => fs.readFileSync(p)
): SentinelSettings {
  const options = config.redisOptions ?? {};
  const masterName = options.sentinelMasterName?.trim();
  if (!masterName) {
    throw redisError('REDIS_CONFIG', 'Enter the name of the master the Sentinel nodes monitor.');
  }
  const seeds: RedisNode[] = [
    { host: redisHost(config), port: config.port || DEFAULT_SENTINEL_PORT },
    ...parseRedisNodeList(options.sentinelNodes, DEFAULT_SENTINEL_PORT)
  ];
  const addressMap = parseRedisAddressMap(options.addressMap);
  const socket = nodeSocketTemplate(config, readFile);
  const sentinelUser = options.sentinelUser?.trim();
  return {
    masterName,
    addressMap,
    options: {
      name: masterName,
      // The seeds are what the user typed (reachable); createSentinel still runs them through the map.
      sentinelRootNodes: seeds,
      sentinelClientOptions: {
        socket: socket && { ...socket },
        ...(sentinelUser ? { username: sentinelUser } : {}),
        ...(options.sentinelPassword ? { password: options.sentinelPassword } : {})
      },
      // Used only by createSentinel's Pub/Sub proxy, which the adapter never calls: no login.
      nodeClientOptions: { socket: socket && { ...socket } },
      // createSentinel looks nodes up as `host:port`; the map is keyed like redisNodeKey.
      nodeAddressMap: address => addressMap.get(redisNodeKey(nodeFromAddress(address))),
      // Driver rule 5a: a nonzero scan compares unmapped and mapped addresses and reconnects every tick.
      scanInterval: 0,
      masterPoolSize: 0,
      maxCommandRediscovers: CONNECT_REDISCOVERS
    }
  };
}

const sameNode = (a: RedisNode | undefined, b: RedisNode | undefined) =>
  !!a && !!b && a.host === b.host && a.port === b.port;

/** The error to report for a failed watcher connect: the last real cause the watcher saw, not its summary. */
function sentinelConnectError(thrown: unknown, seen: unknown, masterName: string): Error {
  const cause = seen instanceof Error ? seen : thrown;
  const message = errorMessage(cause);
  if (/no such master/i.test(message)) {
    return redisError(
      'REDIS_SENTINEL_MASTER',
      `The Sentinel nodes do not monitor a master named "${masterName}".`
    );
  }
  if (/no valid master/i.test(message)) {
    return redisError(
      'REDIS_SENTINEL_MASTER',
      `Sentinel reports no reachable master for "${masterName}" (it may be failing over). Try again shortly.`
    );
  }
  return explainSentinelLoginError(cause);
}

/** A connected Sentinel watcher and the master it currently reports (already mapped to a reachable address). */
export class RedisSentinelTopology {
  /** The master as Sentinel announces it, and where it is reached from here. */
  private current: { announced: RedisNode; reachable: RedisNode } | undefined;
  private lastError: unknown;
  private opened = false;

  private constructor(
    private readonly watcher: RedisSentinelWatcher,
    private readonly settings: SentinelSettings,
    private readonly onMasterChange: (master: RedisNode) => void
  ) {
    watcher.on('error', err => {
      this.lastError = err;
      log.debug('Sentinel watcher error', { error: errorMessage(err) });
    });
    watcher.on('topology-change', event => {
      if (event.type !== 'MASTER_CHANGE' || !event.node) return;
      const reachable = mapRedisNode(event.node, settings.addressMap);
      if (sameNode(reachable, this.current?.reachable)) return;
      this.current = { announced: event.node, reachable };
      if (this.opened) onMasterChange(reachable);
    });
  }

  /** Connects to the first Sentinel node that answers and reads the master. `onMasterChange` runs on every failover. */
  static async open(
    config: ConnectionConfig,
    factory: RedisSentinelFactory,
    onMasterChange: (master: RedisNode) => void
  ): Promise<RedisSentinelTopology> {
    if (redisConnectionMode(config) !== 'sentinel') {
      throw redisError('REDIS_CONFIG', 'This connection is not in Sentinel mode.');
    }
    assertSentinelReachableDirectly(config);
    const settings = buildRedisSentinelSettings(config);
    const topology = new RedisSentinelTopology(factory(settings.options), settings, onMasterChange);
    try {
      await topology.watcher.connect();
    } catch (err) {
      await bestEffort(
        () => topology.watcher.destroy(),
        'destroy a Sentinel watcher that failed',
        log
      );
      throw sentinelConnectError(err, topology.lastError, settings.masterName);
    }
    if (!topology.current) {
      await bestEffort(
        () => topology.watcher.destroy(),
        'destroy a Sentinel watcher without a master',
        log
      );
      throw sentinelConnectError(new Error('no valid master'), undefined, settings.masterName);
    }
    topology.opened = true;
    return topology;
  }

  get masterName(): string {
    return this.settings.masterName;
  }

  /** The master's reachable address. */
  get master(): RedisNode {
    return this.currentMaster().reachable;
  }

  /**
   * The connection fields a client of the current master needs: its reachable address, and, when the address map
   * rewrote the host, the announced one as `tlsServername` so verify-full checks the certificate against the name
   * the master announces (as for a tunnel; an announced IP address is checked as the reachable address).
   */
  masterTarget(): Pick<ConnectionConfig, 'host' | 'port' | 'tlsServername'> {
    const { announced, reachable } = this.currentMaster();
    return {
      ...reachable,
      ...(announced.host !== reachable.host ? { tlsServername: announced.host } : {})
    };
  }

  private currentMaster(): { announced: RedisNode; reachable: RedisNode } {
    if (!this.current) {
      throw redisError('REDIS_NOT_CONNECTED', 'Sentinel has not reported a master.');
    }
    return this.current;
  }

  /** `mymaster at 127.0.0.1:6380`, for the status bar and the connection test. */
  describe(): string {
    return `${this.masterName} at ${redisNodeKey(this.master)}`;
  }

  async close(): Promise<void> {
    this.opened = false;
    try {
      await this.watcher.close();
    } catch (err) {
      log.debug('Graceful Sentinel close failed; destroying', { error: errorMessage(err) });
      await bestEffort(() => this.watcher.destroy(), 'destroy the Sentinel watcher', log);
    }
  }
}
