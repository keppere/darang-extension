// ──────────────────────────────────────────────
// RedisAdapterCore — standalone connection lifecycle on the plan's D3a client model.
//
// Each role owns its own node-redis client (all through the same tunnel/TLS config) so a
// blocking console command, SELECT or WATCH never interferes with the key browser or metadata
// reads, and disconnect() closes every client the adapter opened.
//
// node-redis never reconnects by itself (`reconnectStrategy: false`): a client whose socket dropped stays closed, and
// its role opens a new one on its next use, the primary first (`primaryClient`).
//
// Sentinel mode (R10) points those same clients at the master the Sentinel watcher reports, and on a
// failover drops them all and reopens the primary against the new master (redisSentinel.ts).
// Cluster mode (R9) makes each of them a cluster instance that routes by key (redisCluster.ts); db0 only.
// ──────────────────────────────────────────────

import { createClient, type RedisClientOptions, type TypeMapping } from 'redis';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { quoteIdentifier as sharedQuoteIdentifier } from '@host/shared/sql';
import { log as rootLog } from '@host/worker/log';
import { bestEffort, bestEffortSync } from '@shared/utils/async';
import { errorMessage } from '@shared/utils/errors';
import type { DialectStreamSink } from '@host/worker/dialect';
import {
  explainRedisConnectError,
  formatRedisDatabaseList,
  formatRedisServerVersion,
  normalizeRedisError,
  parseKeyspaceDatabases,
  parseRedisDbIndex,
  parseRedisInfo,
  REDIS_TYPE_KEYWORDS,
  redisConnectionMode,
  redisError,
  standaloneModeNote,
  type RedisCommandDoc,
  type RedisCommandFlags,
  type RedisPubSubMessage
} from '@ext/dialect-redis/shared';
import { buildRedisClientOptions, resolveRedisTlsMode } from './redisSocketOptions';
import {
  assertClusterDatabase,
  defaultClusterFactory,
  openRedisCluster,
  RedisClusterClient,
  type RedisClusterFactory
} from './redisCluster';
import {
  defaultSentinelFactory,
  RedisSentinelTopology,
  type RedisSentinelFactory
} from './redisSentinel';

const log = rootLog.child('redis-adapter');

/** A server or proxy that accepts and closes at once must not be dialled forever. */
const PRIMARY_REOPEN_ATTEMPTS = 3;

/** State of one open Pub/Sub stream owned by a `RedisAdapter` instance (D3a). */
export interface RedisPubSubSession {
  readonly streamId: string;
  readonly client: ManagedRedisClient;
  readonly sink: DialectStreamSink<RedisPubSubMessage>;
  readonly channels: Set<string>;
  readonly patterns: Set<string>;
  /** Sharded channels (`SSUBSCRIBE`). */
  readonly shardChannels: Set<string>;
  closed: boolean;
}

/** Binary-safe Pub/Sub listener invoked by node-redis v5 when `bufferMode` is `true`. */
export type RedisPubSubBufferListener = (message: Buffer, channel: Buffer) => void;

/** Minimal client contract used by RedisAdapterCore (matches `node-redis` v5 `RedisClientType`). */
export interface ManagedRedisClient {
  readonly isOpen: boolean;
  connect(): Promise<unknown>;
  close(): Promise<void>;
  destroy(): void;
  ping(): Promise<unknown>;
  info(section?: string): Promise<string>;
  /** `typeMapping` must be passed here: `withTypeMapping` does not reach `sendCommand` (driver rule 2). */
  sendCommand(
    args: ReadonlyArray<string | Buffer>,
    options?: { typeMapping?: TypeMapping }
  ): Promise<unknown>;
  subscribe(
    channels: string | readonly string[],
    listener: RedisPubSubBufferListener,
    bufferMode: true
  ): Promise<void>;
  unsubscribe(channels: string | readonly string[]): Promise<void>;
  pSubscribe(
    patterns: string | readonly string[],
    listener: RedisPubSubBufferListener,
    bufferMode: true
  ): Promise<void>;
  pUnsubscribe(patterns: string | readonly string[]): Promise<void>;
  sSubscribe(
    channels: string | readonly string[],
    listener: RedisPubSubBufferListener,
    bufferMode: true
  ): Promise<void>;
  sUnsubscribe(channels: string | readonly string[]): Promise<void>;
  duplicate(overrides?: { database?: number }): ManagedRedisClient;
  on(event: 'error', listener: (err: unknown) => void): unknown;
}

export type RedisClientFactory = (options: RedisClientOptions) => ManagedRedisClient;

function wrapNodeRedisClient(client: ReturnType<typeof createClient>): ManagedRedisClient {
  return {
    get isOpen() {
      return client.isOpen;
    },
    connect: () => client.connect(),
    close: () => client.close(),
    destroy: () => client.destroy(),
    ping: () => client.ping(),
    info: section => (section ? client.info(section) : client.info()),
    sendCommand: (args, options) => client.sendCommand(args, options),
    subscribe: (channels, listener, bufferMode) =>
      client.subscribe(
        typeof channels === 'string' ? channels : [...channels],
        listener,
        bufferMode
      ),
    unsubscribe: channels =>
      client.unsubscribe(typeof channels === 'string' ? channels : [...channels]),
    pSubscribe: (patterns, listener, bufferMode) =>
      client.pSubscribe(
        typeof patterns === 'string' ? patterns : [...patterns],
        listener,
        bufferMode
      ),
    pUnsubscribe: patterns =>
      client.pUnsubscribe(typeof patterns === 'string' ? patterns : [...patterns]),
    sSubscribe: (channels, listener, bufferMode) =>
      client.sSubscribe(
        typeof channels === 'string' ? channels : [...channels],
        listener,
        bufferMode
      ),
    sUnsubscribe: channels =>
      client.sUnsubscribe(typeof channels === 'string' ? channels : [...channels]),
    duplicate: overrides => wrapNodeRedisClient(client.duplicate(overrides)),
    on: (event, listener) => client.on(event, listener)
  };
}

const defaultClientFactory: RedisClientFactory = options =>
  wrapNodeRedisClient(createClient(options));

function shouldFallbackToResp2(err: unknown): boolean {
  const msg = errorMessage(err);
  return /\bNOPROTO\b|unknown command.*['"`]?HELLO['"`]?/i.test(msg);
}

function parseDatabasesConfigReply(reply: unknown): number | null {
  let raw: unknown;
  if (Array.isArray(reply)) {
    for (let i = 0; i + 1 < reply.length; i += 2) {
      if (String(reply[i]).toLowerCase() === 'databases') {
        raw = reply[i + 1];
        break;
      }
    }
  } else if (reply && typeof reply === 'object') {
    raw = (reply as Record<string, unknown>).databases;
  }
  if (raw === undefined || raw === null) return null;
  const parsed = Number.parseInt(String(raw), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

async function closeOneClient(client: ManagedRedisClient, role: string): Promise<void> {
  if (!client.isOpen) return;
  try {
    await client.close();
  } catch (err) {
    log.debug('Graceful Redis client close failed; destroying socket', {
      role,
      error: errorMessage(err)
    });
    bestEffort(() => client.destroy(), `destroy Redis ${role} client`, log);
  }
}

export interface ActiveConsoleQuery {
  readonly queryId: string;
  readonly sessionKey: string;
  readonly client: ManagedRedisClient;
  readonly clientId: string | null;
  readonly database: number;
  readonly commandName: string;
  cancelled: boolean;
  readonly abortController: AbortController;
}

export class RedisAdapterCore {
  readonly dialect = 'redis' as const;

  protected readonly clientFactory: RedisClientFactory;
  protected readonly sentinelFactory: RedisSentinelFactory;
  protected readonly clusterFactory: RedisClusterFactory;
  protected config: ConnectionConfig | null = null;
  /** Sentinel mode: the watcher and the master it reports. Null in standalone mode. */
  protected sentinel: RedisSentinelTopology | null = null;
  /** The primary's options (Sentinel: of the current master), with the login and RESP version. Null in a cluster. */
  private primaryClientOptions: (() => RedisClientOptions) | null = null;
  /** The primary being reopened after a drop or a failover, awaited by every caller that needs it. */
  private reopening: Promise<void> | null = null;
  /** Bumped by every disconnect (and so every connect): work started before it belongs to a closed session. */
  private session = 0;
  /** Bumped by every Sentinel failover: a client opened before it may point at the demoted master. */
  private failovers = 0;
  protected primaryDb = 0;
  protected respVersion: 2 | 3 = 3;
  protected cachedVersion: string | null = null;
  /** `redis_mode` of the server's INFO: `standalone`, `cluster` or `sentinel`. */
  private redisMode: string | undefined;
  /** Pre-flight cardinality limit for unbounded console reads (`KEYS`, `HGETALL`, `SMEMBERS`, `LRANGE`, `ZRANGE`). */
  readonly unboundedReadThreshold = 10_000;

  /** D3a: one metadata/browser client per open logical database. */
  protected readonly metadataClients = new Map<number, ManagedRedisClient>();
  /** D3a: one client per console tab, owning that tab's SELECT / MULTI / WATCH / blocking state. */
  protected readonly consoleClients = new Map<string, ManagedRedisClient>();
  /** Recorded `CLIENT ID` per console session (null when the server refused `CLIENT ID`). */
  readonly consoleClientIds = new Map<string, string | null>();
  /** Current logical database index for each console session. */
  protected readonly consoleClientDbs = new Map<string, number>();
  /** Running console queries keyed by queryId (or auto id), for `cancelQuery` and `terminate`. */
  protected readonly activeConsoleQueries = new Map<string, ActiveConsoleQuery>();
  /** Cached `COMMAND INFO` entries fetched lazily on this connection. */
  readonly commandInfoCache = new Map<string, RedisCommandFlags | null>();
  /** Cached `COMMAND DOCS` fetched once per connection (null before first fetch). */
  protected cachedCommandDocs: RedisCommandDoc[] | null = null;
  /** Monotonic sequence for internal query tracking ids when no explicit `queryId` is provided. */
  protected consoleQuerySeq = 0;
  /** D3a: leased clients for WATCH transactions (R4). */
  protected readonly editClients = new Set<ManagedRedisClient>();
  /** D3a: one subscriber client per Pub/Sub tab (R7). */
  protected readonly subscriberClients = new Map<string, ManagedRedisClient>();
  /** Active Pub/Sub sessions keyed by streamId, owned by this adapter instance (R7). */
  protected readonly pubsubSessions = new Map<string, RedisPubSubSession>();
  /** Failure callbacks registered by open Pub/Sub streams so Sentinel failover notifies them cleanly. */
  protected readonly pubsubFailovers = new Map<string, (err: Error) => void>();

  constructor(
    clientFactory: RedisClientFactory = defaultClientFactory,
    sentinelFactory: RedisSentinelFactory = defaultSentinelFactory,
    clusterFactory: RedisClusterFactory = defaultClusterFactory
  ) {
    this.clientFactory = clientFactory;
    this.sentinelFactory = sentinelFactory;
    this.clusterFactory = clusterFactory;
  }

  /** Cluster mode: the primary (db0's metadata client), which knows the masters and slots. Null otherwise. */
  clusterPrimary(): RedisClusterClient | null {
    const primary = this.metadataClients.get(this.primaryDb);
    return primary instanceof RedisClusterClient ? primary : null;
  }

  protected attachErrorHandler(client: ManagedRedisClient, role: string): void {
    client.on('error', err => {
      log.debug('Redis client socket error', {
        connectionId: this.config?.id,
        role,
        error: errorMessage(err)
      });
    });
  }

  protected requirePrimaryClient(): ManagedRedisClient {
    const primary = this.metadataClients.get(this.primaryDb);
    if (!primary || !primary.isOpen) {
      throw redisError('REDIS_NOT_CONNECTED', 'Not connected to a Redis server.');
    }
    return primary;
  }

  /**
   * The primary client, opened again when its connection dropped or a Sentinel failover left none. Callers that
   * arrive meanwhile share one reopen. In cluster mode this is `requirePrimaryClient()`.
   */
  protected async primaryClient(): Promise<ManagedRedisClient> {
    const session = this.session;
    for (let attempt = 0; attempt < PRIMARY_REOPEN_ATTEMPTS; attempt++) {
      const options = this.primaryClientOptions;
      if (!options || this.metadataClients.get(this.primaryDb)?.isOpen) {
        return this.requirePrimaryClient();
      }
      let reopening = this.reopening;
      if (!reopening) {
        const started = this.reopenPrimary(options).finally(() => {
          if (this.reopening === started) this.reopening = null;
        });
        this.reopening = reopening = started;
      }
      // Another failover may drop the reopened primary before this resumes: look again.
      await reopening;
      if (session !== this.session) {
        throw redisError('REDIS_NOT_CONNECTED', 'Not connected to a Redis server.');
      }
    }
    return this.requirePrimaryClient();
  }

  /**
   * Opens a D3a role client from the primary. A failover while it connects would leave it on the demoted master,
   * so it is opened again; a disconnect meanwhile refuses it. The caller registers it (synchronously).
   */
  private async openRoleClient(
    role: string,
    open: (primary: ManagedRedisClient) => ManagedRedisClient
  ): Promise<ManagedRedisClient> {
    const session = this.session;
    for (;;) {
      const failovers = this.failovers;
      const primary = await this.primaryClient();
      const client = open(primary);
      this.attachErrorHandler(client, role);
      try {
        await client.connect();
      } catch (err) {
        bestEffort(() => client.destroy(), `destroy failed Redis ${role} client`, log);
        throw normalizeRedisError(err);
      }
      if (session === this.session && failovers === this.failovers) return client;
      bestEffort(
        () => client.destroy(),
        `destroy Redis ${role} client opened across a change`,
        log
      );
      if (session !== this.session) {
        throw redisError('REDIS_NOT_CONNECTED', 'Not connected to a Redis server.');
      }
    }
  }

  /** Opens the primary, again if a Sentinel master moved while it was opening. */
  private async reopenPrimary(options: () => RedisClientOptions): Promise<void> {
    const session = this.session;
    // The server may come back as another version, with other commands.
    this.cachedVersion = null;
    this.cachedCommandDocs = null;
    this.commandInfoCache.clear();
    for (;;) {
      const master = this.sentinel?.master;
      const client = this.clientFactory(options());
      const role = `metadata:db${this.primaryDb}`;
      this.attachErrorHandler(client, role);
      try {
        await client.connect();
      } catch (err) {
        bestEffort(() => client.destroy(), 'destroy a primary that failed to reopen', log);
        throw normalizeRedisError(err);
      }
      if (session !== this.session) {
        // Disconnected (or reconnected elsewhere) while this was opening.
        bestEffort(() => client.destroy(), 'destroy a primary opened for a closed session', log);
        throw redisError('REDIS_NOT_CONNECTED', 'Not connected to a Redis server.');
      }
      if (this.sentinel?.master === master) {
        this.metadataClients.set(this.primaryDb, client);
        return;
      }
      bestEffort(() => client.destroy(), 'destroy a primary opened on a demoted master', log);
    }
  }

  /**
   * A Sentinel failover: every client points at the demoted master, so all of them go (an edit or a console
   * session in flight fails rather than writing to a replica), and the primary reopens on the new master. The
   * other roles reopen on their next use.
   */
  private followMaster(topology: RedisSentinelTopology): void {
    if (this.sentinel !== topology) return;
    this.failovers++;
    this.cachedVersion = null;
    log.info('Sentinel master changed; reopening Redis clients', {
      connectionId: this.config?.id,
      clients: this.getTrackedClientCount()
    });
    const stale = [
      ...this.metadataClients.values(),
      ...this.consoleClients.values(),
      ...this.editClients,
      ...this.subscriberClients.values()
    ];
    this.metadataClients.clear();
    this.consoleClients.clear();
    this.consoleClientIds.clear();
    this.consoleClientDbs.clear();
    for (const active of this.activeConsoleQueries.values()) {
      active.cancelled = true;
      active.abortController.abort();
    }
    this.activeConsoleQueries.clear();
    this.commandInfoCache.clear();
    this.cachedCommandDocs = null;
    this.editClients.clear();
    this.subscriberClients.clear();
    this.pubsubSessions.clear();
    const failoverCallbacks = [...this.pubsubFailovers.values()];
    this.pubsubFailovers.clear();
    for (const notify of failoverCallbacks) {
      bestEffortSync(
        () =>
          notify(
            redisError('REDIS_FAILOVER', 'Sentinel failover occurred; Pub/Sub stream closed.')
          ),
        'notify Pub/Sub stream of Sentinel failover',
        log
      );
    }
    for (const client of stale) {
      bestEffort(() => client.destroy(), 'destroy a client of the demoted master', log);
    }
    this.primaryClient().catch(err => {
      log.warn('Reopening the Redis primary after a failover failed; retrying on next use', {
        connectionId: this.config?.id,
        error: errorMessage(err)
      });
    });
  }

  async connect(config: ConnectionConfig, password: string): Promise<void> {
    await this.disconnect();
    const session = this.session;
    // A disconnect (or another connect) during any await below owns the adapter now: stop and close what this opened.
    const stillCurrent = () => {
      if (session !== this.session) {
        throw redisError('REDIS_NOT_CONNECTED', 'The connection was closed while connecting.');
      }
    };
    const defaultDb = parseRedisDbIndex(config.database);
    this.config = config;
    this.primaryDb = defaultDb;

    let client: ManagedRedisClient | undefined;
    // Sentinel mode: published on `this.sentinel` only once the primary is up, so a failover during connect
    // cannot race it (it is caught up below).
    let topology: RedisSentinelTopology | null = null;
    try {
      if (redisConnectionMode(config) === 'cluster') {
        assertClusterDatabase(defaultDb);
        const opened = await openRedisCluster(
          config,
          password,
          this.clusterFactory,
          shouldFallbackToResp2
        );
        client = opened.client;
        stillCurrent();
        this.respVersion = opened.resp;
        this.metadataClients.set(defaultDb, client);
        await client.ping();
        stillCurrent();
        this.cachedVersion = await this.readServerVersion(client);
        stillCurrent();
        return;
      }
      // Sentinel mode: the same clients as standalone, pointed at the master the Sentinel nodes report.
      let target = config;
      if (redisConnectionMode(config) === 'sentinel') {
        topology = await RedisSentinelTopology.open(config, this.sentinelFactory, () => {
          if (topology && this.sentinel === topology) this.followMaster(topology);
        });
        stillCurrent();
        target = { ...config, ...topology.masterTarget() };
      }
      let resp: 2 | 3 = 3;
      const v3Options = buildRedisClientOptions(target, password, { resp: 3 });
      client = this.clientFactory(v3Options);
      this.attachErrorHandler(client, `metadata:db${defaultDb}`);
      try {
        await client.connect();
      } catch (err) {
        if (!shouldFallbackToResp2(err)) throw err;
        bestEffort(() => client?.destroy(), 'destroy failed RESP3 Redis client', log);
        resp = 2;
        const v2Options = buildRedisClientOptions(target, password, { resp: 2 });
        client = this.clientFactory(v2Options);
        this.attachErrorHandler(client, `metadata:db${defaultDb}`);
        await client.connect();
      }
      stillCurrent();

      this.respVersion = resp;
      this.metadataClients.set(defaultDb, client);

      await client.ping();
      stillCurrent();
      this.cachedVersion = await this.readServerVersion(client);
      stillCurrent();
      const opened = topology;
      this.primaryClientOptions = () =>
        buildRedisClientOptions({ ...config, ...opened?.masterTarget() }, password, { resp });
      if (topology) {
        this.sentinel = topology;
        const { host, port } = topology.master;
        if (host !== target.host || port !== target.port) this.followMaster(topology);
      }
    } catch (err) {
      const failed = client;
      if (failed) {
        bestEffort(() => failed.destroy(), 'destroy Redis client after connect failure', log);
      }
      const opened = topology;
      if (opened) await bestEffort(() => opened.close(), 'close the Sentinel watcher', log);
      // Only this session's state: a newer session may own the adapter by now.
      if (session === this.session) {
        this.metadataClients.clear();
        this.sentinel = null;
        this.primaryClientOptions = null;
        this.config = null;
        this.cachedVersion = null;
      }
      throw explainRedisConnectError(err, resolveRedisTlsMode(config) !== 'disable');
    }
  }

  private async readServerVersion(client: ManagedRedisClient): Promise<string> {
    this.redisMode = undefined;
    try {
      const raw = await client.info('server');
      const info = parseRedisInfo(raw);
      this.redisMode = info.redis_mode;
      return formatRedisServerVersion(info);
    } catch (err) {
      log.debug('INFO server failed; using default Redis product label', {
        connectionId: this.config?.id,
        error: errorMessage(err)
      });
      return 'Redis';
    }
  }

  /** Returns the negotiated protocol version (`2` or `3`) for this connection. */
  getRespVersion(): 2 | 3 {
    return this.respVersion;
  }

  /** Returns the total number of live tracked clients across all D3a roles. */
  getPrimaryDb(): number {
    return this.primaryDb;
  }

  getTrackedClientCount(): number {
    return (
      this.metadataClients.size +
      this.consoleClients.size +
      this.editClients.size +
      this.subscriberClients.size
    );
  }

  /** D3a: returns (or opens via duplicate) the dedicated metadata/browser client for a logical database. */
  async getMetadataClient(database: number): Promise<ManagedRedisClient> {
    if (this.clusterPrimary()) assertClusterDatabase(database);
    if (database === this.primaryDb) return this.primaryClient();
    const existing = this.metadataClients.get(database);
    if (existing?.isOpen) return existing;
    const client = await this.openRoleClient(`metadata:db${database}`, primary =>
      primary.duplicate({ database })
    );
    // Two requests may open it at once: the first one stays, so that no client is left untracked.
    const first = this.metadataClients.get(database);
    if (first?.isOpen) {
      bestEffort(() => client.destroy(), 'destroy a second metadata client', log);
      return first;
    }
    this.metadataClients.set(database, client);
    return client;
  }

  /** D3a: returns (or opens) the dedicated client owned by a console tab session. */
  async getConsoleClient(
    sessionKey: string,
    database = this.primaryDb
  ): Promise<ManagedRedisClient> {
    const existing = this.consoleClients.get(sessionKey);
    if (existing?.isOpen) return existing;
    const client = await this.openRoleClient(`console:${sessionKey}`, primary =>
      primary.duplicate({ database })
    );
    this.consoleClients.set(sessionKey, client);
    this.consoleClientDbs.set(sessionKey, database);
    this.consoleClientIds.delete(sessionKey);
    return client;
  }

  /** Destroys ONLY the specified console session's client and reopens a fresh one on the same database. */
  async destroyAndReopenConsoleClient(
    sessionKey: string,
    clientToDestroy: ManagedRedisClient,
    database: number
  ): Promise<void> {
    if (this.consoleClients.get(sessionKey) === clientToDestroy) {
      this.consoleClients.delete(sessionKey);
      this.consoleClientIds.delete(sessionKey);
    }
    void bestEffort(
      () => clientToDestroy.destroy(),
      `destroy Redis console:${sessionKey} client`,
      log
    );
    if (!this.config) return;
    try {
      await this.getConsoleClient(sessionKey, database);
    } catch (err) {
      log.debug('Reopening Redis console client after cancel failed; will retry on next command', {
        connectionId: this.config?.id,
        error: errorMessage(err)
      });
    }
  }

  /** D3a: releases and closes a console tab's dedicated client. */
  async releaseSession(sessionKey: string): Promise<void> {
    const client = this.consoleClients.get(sessionKey);
    this.consoleClients.delete(sessionKey);
    this.consoleClientIds.delete(sessionKey);
    this.consoleClientDbs.delete(sessionKey);
    if (!client) return;
    await closeOneClient(client, `console:${sessionKey}`);
  }

  /** D3a: opens a dedicated client leased for a WATCH/MULTI/EXEC edit transaction. */
  async acquireEditClient(database = this.primaryDb): Promise<ManagedRedisClient> {
    const client = await this.openRoleClient(`edit:db${database}`, primary =>
      primary.duplicate({ database })
    );
    this.editClients.add(client);
    return client;
  }

  /** D3a: closes and forgets a leased edit client. */
  async releaseEditClient(client: ManagedRedisClient): Promise<void> {
    this.editClients.delete(client);
    await closeOneClient(client, 'edit');
  }

  /** D3a: opens a dedicated subscriber client owned by a Pub/Sub tab. */
  async openSubscriberClient(subscriberId: string): Promise<ManagedRedisClient> {
    await this.closeSubscriberClient(subscriberId);
    const client = await this.openRoleClient(`subscriber:${subscriberId}`, primary =>
      primary.duplicate()
    );
    this.subscriberClients.set(subscriberId, client);
    return client;
  }

  /** D3a: destroys and forgets a Pub/Sub tab's subscriber client. */
  async closeSubscriberClient(subscriberId: string): Promise<void> {
    const client = this.subscriberClients.get(subscriberId);
    if (!client) return;
    this.subscriberClients.delete(subscriberId);
    bestEffort(() => client.destroy(), `destroy Redis subscriber ${subscriberId}`, log);
  }

  /** False once disconnected (the adapter contract's dead-connection check), as other adapters answer. */
  async ping(): Promise<boolean> {
    if (!this.config) return false;
    const primary = await this.primaryClient();
    try {
      const reply = await primary.ping();
      return String(reply).toUpperCase() === 'PONG';
    } catch (err) {
      throw normalizeRedisError(err);
    }
  }

  async getVersion(): Promise<string> {
    if (!this.cachedVersion) {
      const primary = await this.primaryClient();
      this.cachedVersion = await this.readServerVersion(primary);
    }
    const cluster = this.clusterPrimary();
    if (cluster) return `${this.cachedVersion} · cluster of ${cluster.shards().length} masters`;
    // Sentinel mode: the status bar names the master the session is on.
    return this.sentinel
      ? `${this.cachedVersion} · ${this.sentinel.describe()}`
      : this.cachedVersion;
  }

  /** The connection test's note: in Sentinel mode the master the nodes reported, in Standalone mode a mode that fits the server better. */
  async getConnectionNote(): Promise<string | undefined> {
    const cluster = this.clusterPrimary();
    if (cluster) return `Cluster with ${cluster.shards().length} masters.`;
    return this.sentinel
      ? `Sentinel master ${this.sentinel.describe()}.`
      : standaloneModeNote(this.redisMode);
  }

  async getDatabases(): Promise<string[]> {
    // A cluster serves db0 only.
    if (this.clusterPrimary()) return formatRedisDatabaseList(1, [], 0);
    const primary = await this.primaryClient();
    try {
      const reply = await primary.sendCommand(['CONFIG', 'GET', 'databases']);
      const count = parseDatabasesConfigReply(reply);
      if (count !== null) {
        return formatRedisDatabaseList(count, [], this.primaryDb);
      }
    } catch (err) {
      log.debug('CONFIG GET databases unavailable; falling back to INFO keyspace', {
        connectionId: this.config?.id,
        error: errorMessage(err)
      });
    }

    try {
      const rawKeyspace = await primary.info('keyspace');
      const keyspaceDbs = parseKeyspaceDatabases(parseRedisInfo(rawKeyspace));
      return formatRedisDatabaseList(null, keyspaceDbs, this.primaryDb);
    } catch (err) {
      log.debug('INFO keyspace unavailable; returning default logical database only', {
        connectionId: this.config?.id,
        error: errorMessage(err)
      });
      return formatRedisDatabaseList(null, [], this.primaryDb);
    }
  }

  async disconnect(): Promise<void> {
    this.session++;
    const toClose: Array<[ManagedRedisClient, string]> = [];
    for (const [db, client] of this.metadataClients) toClose.push([client, `metadata:db${db}`]);
    for (const [key, client] of this.consoleClients) toClose.push([client, `console:${key}`]);
    for (const client of this.editClients) toClose.push([client, 'edit']);
    for (const [id, client] of this.subscriberClients) toClose.push([client, `subscriber:${id}`]);

    this.metadataClients.clear();
    this.consoleClients.clear();
    this.consoleClientIds.clear();
    this.consoleClientDbs.clear();
    for (const active of this.activeConsoleQueries.values()) {
      active.cancelled = true;
      active.abortController.abort();
    }
    this.activeConsoleQueries.clear();
    this.commandInfoCache.clear();
    this.cachedCommandDocs = null;
    this.editClients.clear();
    this.subscriberClients.clear();
    this.pubsubSessions.clear();
    this.pubsubFailovers.clear();
    const topology = this.sentinel;
    this.sentinel = null;
    this.primaryClientOptions = null;
    this.reopening = null;
    this.config = null;
    this.cachedVersion = null;
    this.primaryDb = 0;

    await Promise.allSettled([
      ...toClose.map(([client, role]) => closeOneClient(client, role)),
      ...(topology ? [topology.close()] : [])
    ]);
  }

  quoteIdentifier(name: string): string {
    return sharedQuoteIdentifier(name, 'redis');
  }

  getTypeKeywords(): string[] {
    return [...REDIS_TYPE_KEYWORDS];
  }
}
