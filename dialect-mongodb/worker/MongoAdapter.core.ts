// ──────────────────────────────────────────────
// MongoAdapterCore — one MongoClient per connection: connect, sign in, what the server is, close.
// ──────────────────────────────────────────────

import {
  MongoClient,
  type Document,
  type ListDatabasesResult,
  type MongoClientOptions
} from 'mongodb';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/worker/log';
import {
  formatMongoNode,
  asksBeforeDangerous,
  isMongoReadOnly,
  mongoError,
  mongoHost,
  mongoSeeds,
  mongoServers,
  normalizeMongoError,
  noUsableServer,
  signInFailure
} from '@ext/dialect-mongodb/shared';
import { buildMongoClientSettings, mongoStopSettings } from './mongoClientOptions';
import { answers, watchServers } from './mongoReachability';
import { MongoServerKiller, trackMongoServers } from './mongoRunKiller';
import { MongoRuns, type MongoRun, type MongoRunSettings } from './mongoRuns';

const log = rootLog.child('mongodb-adapter');

/** By name: the driver is loaded with the adapter, and its classes are not needed for this. */
const isSelectionFailure = (err: unknown) =>
  err instanceof Error && err.name === 'MongoServerSelectionError';

const PROBE_TIMEOUT_MS = 2_000;

/** The parts of `hello` that say what we are connected to. */
interface HelloReply {
  setName?: string;
  secondary?: boolean;
  /** `isdbgrid` from a router of a sharded cluster. */
  msg?: string;
}

export interface MongoServerFacts {
  readonly isSharded: boolean;
  /** A replica set or a sharded cluster: a standalone server has none. */
  readonly hasTransactions: boolean;
  /** Connected to this one member, which takes no writes. */
  readonly isDirectSecondary: boolean;
}

/** The server, and what the user allows this connection to do there. */
export interface MongoPlaceFacts extends MongoServerFacts {
  readonly isReadOnly: boolean;
}

const UNKNOWN_SERVER: MongoServerFacts = {
  isSharded: false,
  hasTransactions: false,
  isDirectSecondary: false
};

/**
 * A read command that goes where the connection reads. The driver sends `db.command()` and `listDatabases()` to the
 * primary otherwise, so a replica set without one could not even be opened.
 */
function adminCommand(client: MongoClient, command: Document): Promise<Document> {
  return client.db('admin').command(command, { readPreference: client.readPreference });
}

/** `authorizedDatabases` lets a user without the `listDatabases` privilege see the ones they can use. */
export function listDatabases(client: MongoClient): Promise<ListDatabasesResult> {
  return client.db('admin').admin().listDatabases({
    nameOnly: true,
    authorizedDatabases: true,
    readPreference: client.readPreference
  });
}

export type MongoClientFactory = (uri: string, options: MongoClientOptions) => MongoClient;

export class MongoAdapterCore {
  readonly dialect = 'mongodb' as const;

  private client: MongoClient | null = null;
  private runs: MongoRuns | null = null;
  private config: ConnectionConfig | null = null;
  /** Bumped by every connect and disconnect: a connect that finds it changed belongs to a closed session. */
  private session = 0;
  private version: string | null = null;
  /** The running queries, by the caller's id for them. */
  protected readonly queries = new Map<string | symbol, AbortController>();
  private facts = UNKNOWN_SERVER;

  constructor(
    private readonly createClient: MongoClientFactory = (uri, options) =>
      new MongoClient(uri, options)
  ) {}

  protected requireClient(): MongoClient {
    if (!this.client) throw mongoError('MONGO_NOT_CONNECTED', 'Not connected to a MongoDB server.');
    return this.client;
  }

  protected get connectionConfig(): ConnectionConfig | undefined {
    return this.config ?? undefined;
  }

  /** The database a call works on: the one asked for, else the connection's own. */
  protected databaseFor(asked?: string): string {
    const name = asked?.trim() || this.config?.database?.trim();
    if (!name) throw mongoError('MONGO_UNSUPPORTED', 'Choose a database for this tab.');
    return name;
  }

  /** Runs a driver call, turning what it throws into an error whose code crosses the worker boundary. */
  protected async run<T>(work: (client: MongoClient) => Promise<T>): Promise<T> {
    const client = this.requireClient();
    try {
      return await work(client);
    } catch (err) {
      throw normalizeMongoError(err);
    }
  }

  /** Runs an operation that Stop can end on the server. `work` spreads `run.options()` into every driver call. */
  async runStoppable<T>(
    work: (client: MongoClient, run: MongoRun) => Promise<T>,
    settings?: MongoRunSettings
  ): Promise<T> {
    const { runs } = this;
    return this.run(client => {
      if (!runs) throw mongoError('MONGO_NOT_CONNECTED', 'Not connected to a MongoDB server.');
      return runs.run(run => work(client, run), settings);
    });
  }

  async connect(config: ConnectionConfig, password: string): Promise<void> {
    await this.disconnect();
    const session = this.session;
    const settings = buildMongoClientSettings(config, password);
    let client: MongoClient | undefined;
    try {
      client = this.createClient(settings.uri, settings.options);
      const servers = trackMongoServers(client);
      await this.open(client);
      const hello = (await adminCommand(client, { hello: 1 })) as HelloReply;
      const { version } = await adminCommand(client, { buildInfo: 1 });
      if (session !== this.session) {
        throw mongoError('MONGO_NOT_CONNECTED', 'The connection was closed while connecting.');
      }
      const { options } = client;
      this.client = client;
      this.runs = new MongoRuns(
        client,
        new MongoServerKiller(
          servers,
          address => mongoStopSettings(settings, address, options, !!config.tunnelSocketPath),
          stop => this.createClient(stop.uri, stop.options)
        )
      );
      this.config = config;
      this.version = typeof version === 'string' ? version : null;
      const isSharded = hello.msg === 'isdbgrid';
      this.facts = {
        isSharded,
        hasTransactions: isSharded || !!hello.setName,
        isDirectSecondary: client.options.directConnection && hello.secondary === true
      };
    } catch (err) {
      if (client) await this.close(client);
      throw this.connectFailure(normalizeMongoError(err), config, client);
    }
  }

  private async open(client: MongoClient): Promise<void> {
    const { allFailed, tried, stop } = watchServers(client);
    try {
      await Promise.race([client.connect(), allFailed]);
    } catch (err) {
      const servers = tried();
      if (!isSelectionFailure(err) || servers.length === 0) throw err;
      throw noUsableServer(servers);
    } finally {
      stop();
    }
    if (!client.options.credentials) await this.assertOpenWithoutLogin(client);
  }

  /** A server with sign-in on lets anyone connect and refuses the first command. Say so now, not in the tree. */
  private async assertOpenWithoutLogin(client: MongoClient): Promise<void> {
    try {
      await listDatabases(client);
    } catch (err) {
      const failure = normalizeMongoError(err);
      if ((failure as { code?: unknown }).code !== 'Unauthorized') throw failure;
      throw mongoError('MONGO_LOGIN_REQUIRED', 'This server asks for a user and password.');
    }
  }

  /** The driver's SRV failures that are not DNS errors have no code: no server listed, or one of another domain. */
  private connectFailure(err: Error, config: ConnectionConfig, client?: MongoClient): Error {
    const { source, mechanism } = client?.options.credentials ?? {};
    if ((err as { code?: unknown }).code === 'AuthenticationFailed' && source && mechanism) {
      // A certificate and LDAP have their users outside the server's databases.
      return source === '$external' ? err : signInFailure(source);
    }
    const isLookup =
      mongoServers(config) === 'srv' &&
      (err.name === 'MongoAPIError' || err.name === 'MongoParseError');
    return isLookup ? mongoError('MONGO_LOOKUP', err.message) : err;
  }

  private async close(client: MongoClient): Promise<void> {
    await bestEffort(client.close(), 'close the MongoDB client', log);
  }

  async disconnect(): Promise<void> {
    this.session++;
    const { client, runs } = this;
    this.client = null;
    this.runs = null;
    this.config = null;
    this.version = null;
    this.facts = UNKNOWN_SERVER;
    // A write goes on without its client, so it is stopped first.
    if (runs) await runs.close();
    if (client) await this.close(client);
  }

  async ping(): Promise<boolean> {
    if (!this.client) return false;
    await this.run(client => adminCommand(client, { ping: 1 }));
    return true;
  }

  /** The server's version, and for a direct connection to a secondary that it only reads. */
  async getVersion(): Promise<string> {
    this.requireClient();
    const version = this.version ?? '';
    return this.facts.isDirectSecondary ? `${version} (secondary, read-only)`.trim() : version;
  }

  /** For the connection test: which of several servers did not answer. One that does is enough to connect. */
  async getConnectionNote(): Promise<string | undefined> {
    const client = this.requireClient();
    if (this.facts.isDirectSecondary)
      return 'This is a secondary, so it can be read but not written.';
    if (!this.config || mongoServers(this.config) === 'one') return undefined;
    const servers = client.options.hosts;
    const up = await Promise.all(
      servers.map(({ host, port }) => !!host && answers(host, port ?? 27017, PROBE_TIMEOUT_MS))
    );
    const silent = servers.filter((_server, i) => !up[i]).map(String);
    if (silent.length > 0) return `No answer from ${silent.join(', ')}.`;
    return `All ${servers.length} servers answer.`;
  }

  get server(): MongoPlaceFacts {
    return { ...this.facts, isReadOnly: this.isReadOnly };
  }

  /** The server as the connection names it: through a tunnel, the driver knows a socket only. */
  get connectedTo(): { readonly version: string; readonly address: string } {
    const { config, version } = this;
    if (!config) return { version: '', address: '' };
    const address =
      mongoServers(config) === 'srv' ? mongoHost(config) : formatMongoNode(mongoSeeds(config)[0]);
    return { version: version ?? '', address };
  }

  get isReadOnly(): boolean {
    return isMongoReadOnly(this.config ?? undefined);
  }

  readonly hasSparseRows = true;

  get asksFirst(): boolean {
    return asksBeforeDangerous(this.config ?? undefined);
  }

  quoteIdentifier(name: string): string {
    return JSON.stringify(name);
  }

  getTypeKeywords(): string[] {
    return [];
  }
}
