// ──────────────────────────────────────────────
// PostgreSQLAdapterCore — connection lifecycle, transactions, the SQL execution engine, and
// dialect helpers shared by every other PostgreSQLAdapter.*.ts file. Every other file's methods
// are typed `this: PostgreSQLAdapter` (the fully composed class from PostgreSQLAdapter.ts) and
// rely on this class for connection state.
// ──────────────────────────────────────────────

import {
  Pool,
  Client,
  Query,
  type PoolClient,
  type ClientConfig,
  type FieldDef,
  type QueryArrayConfig
} from 'pg';
import { Socket } from 'net';
import { connectTimeoutMs } from '@host/worker/dialect';
import * as fs from 'fs';
import type { ConnectionConfig, DbServerStats } from '@shared/types/connection.types';
import type { QueryResult, FieldInfo } from '@shared/types/query.types';
import type { QueryExecOptions } from '@host/worker/dialect';
import { splitStatements } from '@host/shared/sql';
import { closeIdleClients } from './idleClients';
import { pgTemporalKind, pgUserQueryTypes } from './pgValues';
import { TabSessions } from '@host/worker/tabSessions';
import { leavesSessionState } from './sessionState';
import { isInTransaction, postgresSessionDriver, returnToPool } from './tabSessions';
import { errorMessage } from '@shared/utils/errors';
import { bestEffort } from '@shared/utils/async';
import { dedupeColumnNames, rowFromValues } from '@shared/utils/resultColumns';
import { log as rootLog } from '@host/worker/log';

const log = rootLog.child('postgresql');

/**
 * Append Postgres's SQLSTATE and any DETAIL / HINT / CONTEXT lines to a driver error's message,
 * so the results panel shows the same diagnostic block `psql` would (issue #104, P13). The
 * original error object is mutated and returned — `.code` (SQLSTATE), `.position` (1-based char
 * offset, used for Monaco markers), `.severity` etc. are left intact for callers that read them.
 */
export function enrichPgError(err: unknown): unknown {
  if (!err || typeof err !== 'object') return err;
  const e = err as {
    message?: string;
    code?: string;
    detail?: string;
    hint?: string;
    where?: string;
    _enriched?: boolean;
  };
  if (e._enriched || !e.message) return err;
  const code = e.code ? ` (SQLSTATE ${e.code})` : '';
  const extra: string[] = [];
  if (e.detail) extra.push(`DETAIL:  ${e.detail}`);
  if (e.hint) extra.push(`HINT:  ${e.hint}`);
  if (e.where) extra.push(`CONTEXT:  ${e.where}`);
  e.message = `${e.message}${code}${extra.length ? '\n' + extra.join('\n') : ''}`;
  e._enriched = true;
  return err;
}

/** A connected pg client carries its backend pid as `processID`, which the typings omit. */
function backendPid(client: PoolClient | Client): number | undefined {
  const { processID } = client as { processID?: number | null };
  return processID ?? undefined;
}

interface PgTopQueryRow {
  query: string;
  calls: string | number;
  total_exec_time: string | number;
  mean_exec_time: string | number;
  rows: string | number;
}

interface PgTypeNameRow {
  oid: number;
  category: string;
  name: string | null;
  elem_name: string | null;
}

interface PgColumnOriginRow {
  table_id: number;
  table_name: string;
  schema_name: string;
  column_id: number;
  column_name: string;
}

/** The result-column fields `mapFields` reads from a pg result. */
type PgResultField = Pick<FieldDef, 'name' | 'tableID' | 'columnID' | 'dataTypeID'>;

/** A pg driver error: the SQLSTATE `code` plus the `originalCode` slot the cancel path fills. */
interface PgError extends Error {
  code?: string;
  originalCode?: string;
}

function isPgError(err: unknown): err is PgError {
  return typeof err === 'object' && err !== null;
}

export function commentOutPostgreSqlCliCommands(sql: string): string {
  return sql.replace(/^[ \t]*(\\(?:connect|c|i|q|d[a-z]*|echo|set|copy))\b/gim, (_match, p1) => {
    return '--' + p1.slice(2);
  });
}

export function isCursorSupported(sql: string): boolean {
  const stripped = sql
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/--.*$/gm, '')
    .trim()
    .replace(/^\(+/, '')
    .trim();
  // EXPLAIN cannot be the body of a cursor.
  if (!/^(select|with|values|table)\b/i.test(stripped)) return false;
  // Several statements cannot be the body of a cursor: DECLARE would take the first and the rest
  // would run outside it. Such a script is streamed as usual.
  return splitStatements(sql, 'postgresql').filter(part => part.trim().length > 0).length === 1;
}

/**
 * The session settings a connection's Advanced section asks for, as pg pool
 * options. `search_path` travels in the startup packet (`options`) rather than
 * a `SET`: `query()` runs `SET search_path TO DEFAULT` before every statement,
 * and DEFAULT is the startup value. libpq splits `options` on whitespace, so
 * spaces and backslashes in the value are escaped — a value can't smuggle in a
 * second `-c`. The statement timeout is not here: it applies only to statements
 * the user runs (see `query()`), never to the explorer's catalog reads.
 */
export function buildPgSessionOptions(config: ConnectionConfig): {
  connectionTimeoutMillis: number;
  application_name?: string;
  options?: string;
} {
  const searchPath = config.pgOptions?.searchPath?.trim();
  // eslint-disable-next-line no-control-regex -- control characters are exactly what's refused
  if (searchPath && /[\u0000-\u001f\u007f]/.test(searchPath)) {
    throw new Error('The search path cannot contain control characters.');
  }
  const appName = config.pgOptions?.applicationName?.trim();
  return {
    connectionTimeoutMillis: connectTimeoutMs(config),
    ...(appName ? { application_name: appName } : {}),
    ...(searchPath
      ? { options: `-c search_path=${searchPath.replace(/\\/g, '\\\\').replace(/\s/g, '\\ ')}` }
      : {})
  };
}

/**
 * pg's `stream` for a connection through an SSH tunnel: a real socket whose
 * `connect()` goes to the tunnel's private socket, whatever host and port pg
 * asks for. Undefined otherwise, so pg opens its own TCP socket.
 */
export function pgTunnelStream(config: ConnectionConfig): (() => Socket) | undefined {
  const path = config.tunnelSocketPath;
  if (!path) return undefined;
  return () => {
    const socket = new Socket();
    const connect = socket.connect.bind(socket) as (options: { path: string }) => Socket;
    (socket as unknown as { connect: () => Socket }).connect = () => connect({ path });
    return socket;
  };
}

/** Milliseconds for `SET statement_timeout`, or 0 when none is configured. */
export function statementTimeoutMs(config: ConnectionConfig | null): number {
  const sec = config?.pgOptions?.statementTimeoutSec;
  return sec && sec > 0 ? Math.round(sec * 1000) : 0;
}

/**
 * Builds the `ssl` option pg's Client/Pool expects, from either the modern SslConfig shape or
 * the legacy boolean (true → encrypted with no certificate validation, matching the previous
 * hardcoded behavior). Certificate files are read eagerly so a missing/unreadable file surfaces
 * as a clear connection error rather than a cryptic TLS failure.
 */
export function buildSslOptions(config: ConnectionConfig): ClientConfig['ssl'] {
  if (config.sslConfig) {
    const { mode, caCertPath, clientCertPath, clientKeyPath } = config.sslConfig;
    if (mode === 'disable') return undefined;
    const opts: Exclude<ClientConfig['ssl'], boolean | undefined> = {
      rejectUnauthorized: mode === 'verify-ca' || mode === 'verify-full'
    };
    // libpq's verify-ca checks the certificate chain but not the host name; Node
    // checks the name whenever rejectUnauthorized is set, so turn that part off.
    if (mode === 'verify-ca') opts.checkServerIdentity = () => undefined;
    // Through an SSH tunnel the socket goes to 127.0.0.1; verify (and send SNI
    // for) the real server's name instead. pg keeps an explicit servername
    // when the host is an IP address.
    if (config.tlsServername) opts.servername = config.tlsServername;
    try {
      if (caCertPath) opts.ca = fs.readFileSync(caCertPath, 'utf8');
      if (clientCertPath) opts.cert = fs.readFileSync(clientCertPath, 'utf8');
      if (clientKeyPath) opts.key = fs.readFileSync(clientKeyPath, 'utf8');
    } catch (err) {
      throw new Error(`Failed to read SSL certificate file: ${errorMessage(err)}`);
    }
    return opts;
  }
  return config.ssl ? { rejectUnauthorized: false } : undefined;
}

const OID_MAP: Record<number, string> = {
  16: 'BOOLEAN',
  17: 'BYTEA',
  18: 'CHAR',
  19: 'NAME',
  20: 'BIGINT',
  21: 'SMALLINT',
  23: 'INTEGER',
  25: 'TEXT',
  26: 'OID',
  600: 'POINT',
  700: 'REAL',
  701: 'DOUBLE PRECISION',
  1042: 'CHAR',
  1043: 'VARCHAR',
  1082: 'DATE',
  1083: 'TIME',
  1114: 'TIMESTAMP',
  1184: 'TIMESTAMPTZ',
  1700: 'NUMERIC',
  2950: 'UUID',
  3802: 'JSONB',
  // Well-known array types — their element OIDs are in the scalar block above. Anything not
  // listed here (a custom enum/composite array, a rarer builtin) is resolved from pg_type at
  // runtime in mapFields().
  1000: 'BOOLEAN[]',
  1001: 'BYTEA[]',
  1002: 'CHAR[]',
  1005: 'SMALLINT[]',
  1007: 'INTEGER[]',
  1009: 'TEXT[]',
  1014: 'CHAR[]',
  1015: 'VARCHAR[]',
  1016: 'BIGINT[]',
  1021: 'REAL[]',
  1022: 'DOUBLE PRECISION[]',
  1028: 'OID[]',
  1115: 'TIMESTAMP[]',
  1182: 'DATE[]',
  1183: 'TIME[]',
  1185: 'TIMESTAMPTZ[]',
  1231: 'NUMERIC[]',
  199: 'JSON[]',
  2951: 'UUID[]',
  3807: 'JSONB[]'
};

/** A reserved connection of a database backup. Statements on it run one at a time, in the order they were sent. */
export interface BackupSession {
  client: PoolClient;
  timer: NodeJS.Timeout;
  tail: Promise<unknown>;
}

export class PostgreSQLAdapterCore {
  readonly dialect = 'postgresql' as const;

  pools = new Map<string, Pool>();
  activeTransaction: PoolClient | null = null;
  config: ConnectionConfig | null = null;
  password = '';
  currentDatabase = '';
  physicalDatabases = new Set<string>();
  /** A rename or drop under way; `done` resolves to the name the database has when it is over, none if it was dropped. */
  exclusiveChange: { database: string; done: Promise<string | undefined> } | undefined = undefined;
  /** Dedicated connections of a database backup (see PostgreSQLAdapter.session.ts); never pooled again. */
  snapshotSessions = new Map<string, BackupSession>();
  writeSessions = new Map<string, BackupSession>();
  readonly tabSessions = new TabSessions(
    postgresSessionDriver(() => statementTimeoutMs(this.config) > 0)
  );
  activePids = new Set<number>();
  activeQueries = new Map<
    string,
    {
      pid: number;
      client: PoolClient | Client;
      cancelled: boolean;
    }
  >();

  async connect(config: ConnectionConfig, password: string): Promise<void> {
    this.config = config;
    this.password = password;
    this.currentDatabase = config.database || 'postgres';

    // Connect to the default database (or postgres/user default) to verify settings
    const defaultDb = config.database || 'postgres';
    const pool = this.getPoolForDatabase(defaultDb);

    try {
      const client = await pool.connect();
      await client.query('SELECT 1');
      client.release();

      // Cache the physical databases
      this.physicalDatabases.clear();
      this.physicalDatabases.add(defaultDb);
      try {
        const dbs = await this.getDatabases();
        for (const db of dbs) {
          this.physicalDatabases.add(db);
        }
      } catch {
        // Ignore if we can't list databases, fall back to defaultDb
      }
    } catch (err) {
      await this.disconnect();
      throw err;
    }
  }

  async disconnect(): Promise<void> {
    // A backup session holds a pooled client; pool.end() would wait for it forever.
    for (const sessions of [this.snapshotSessions, this.writeSessions]) {
      for (const [id, session] of Array.from(sessions.entries())) {
        sessions.delete(id);
        clearTimeout(session.timer);
        await bestEffort(
          session.client.query('ROLLBACK'),
          'rollback of backup session on disconnect',
          log
        );
        session.client.release(true);
      }
    }
    this.tabSessions.closeAll();
    if (this.activeTransaction) {
      try {
        await this.activeTransaction.query('ROLLBACK');
      } catch {
        // ignore
      }
      this.activeTransaction.release();
      this.activeTransaction = null;
    }

    for (const pool of this.pools.values()) {
      await pool.end();
    }
    this.pools.clear();
    this.activeQueries.clear();
    this.activePids.clear();
    this.config = null;
    this.password = '';
    this.currentDatabase = '';
    this.physicalDatabases.clear();
  }

  /** Record that `name` is a real database now (created out-of-band — e.g. a `CREATE DATABASE`
   *  statement run by "Run SQL File"). The pool router only targets databases it knows about,
   *  so without this a later `query(sql, [], name)` falls back to the current pool. */
  registerDatabase(name: string): void {
    this.physicalDatabases.add(name);
  }

  async getVersion(): Promise<string> {
    try {
      const pool = this.getPoolForDatabase(this.currentDatabase);
      const { rows } = await pool.query("SELECT current_setting('server_version') as version");
      return rows[0]?.version || 'Unknown';
    } catch {
      return 'Unknown';
    }
  }

  async getServerStats(database?: string): Promise<DbServerStats> {
    if (!this.config) {
      throw new Error('Database not connected');
    }
    const dbName = database || this.currentDatabase || this.config.database || 'postgres';
    const pool = this.getPoolForDatabase(dbName);

    // 1. Get server version & OS info
    const verRes = await pool.query('SELECT version() as full_version');
    const fullVersion = verRes.rows[0]?.full_version || '';

    // Parse OS from full version string (e.g. "PostgreSQL 14.1 on x86_64-pc-linux-gnu...")
    let os = 'Unknown';
    if (fullVersion.toLowerCase().includes('linux')) {
      os = 'Linux';
    } else if (
      fullVersion.toLowerCase().includes('windows') ||
      fullVersion.toLowerCase().includes('mingw') ||
      fullVersion.toLowerCase().includes('msvc')
    ) {
      os = 'Windows';
    } else if (
      fullVersion.toLowerCase().includes('darwin') ||
      fullVersion.toLowerCase().includes('apple')
    ) {
      os = 'macOS';
    }

    const shortVerRes = await pool.query("SELECT current_setting('server_version') as version");
    const serverVersion = shortVerRes.rows[0]?.version || 'Unknown';

    // 2. Port & SSL usage
    const portRes = await pool.query('SHOW port;');
    const port = parseInt(portRes.rows[0]?.port || String(this.config.port), 10);

    let sslEnabled =
      this.config.sslConfig?.mode && this.config.sslConfig.mode !== 'disable'
        ? 'Yes'
        : this.config.ssl
          ? 'Yes'
          : 'No';
    try {
      const sslRes = await pool.query(
        'SELECT ssl_is_used() as ssl_used FROM pg_stat_ssl WHERE pid = pg_backend_pid()'
      );
      if (sslRes.rows[0]?.ssl_used === true) {
        sslEnabled = 'Yes';
      }
    } catch {
      // Ignored if pg_stat_ssl is not accessible, fallback to config setting
    }

    // 3. Uptime (seconds)
    let uptimeSeconds = 0;
    let uptimeFormatted = 'Unknown';
    try {
      const uptimeRes = await pool.query(
        'SELECT EXTRACT(EPOCH FROM (now() - pg_postmaster_start_time()))::int as uptime'
      );
      uptimeSeconds = uptimeRes.rows[0]?.uptime || 0;

      const days = Math.floor(uptimeSeconds / 86400);
      const hours = Math.floor((uptimeSeconds % 86400) / 3600);
      const minutes = Math.floor((uptimeSeconds % 3600) / 60);
      const seconds = uptimeSeconds % 60;

      uptimeFormatted = '';
      if (days > 0) uptimeFormatted += `${days} days, `;
      uptimeFormatted += `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    } catch {
      // Ignore
    }

    // 4. Threads/Connections
    let threads = 0;
    await bestEffort(
      async () => {
        const threadsRes = await pool.query(
          'SELECT count(*)::int as threads FROM pg_stat_activity'
        );
        threads = threadsRes.rows[0]?.threads || 0;
      },
      'read connection count',
      log
    );

    // 5. Questions/Transactions
    let questions = 0;
    await bestEffort(
      async () => {
        const xactRes = await pool.query(
          'SELECT sum(xact_commit + xact_rollback)::bigint as total FROM pg_stat_database'
        );
        questions = parseInt(xactRes.rows[0]?.total || '0', 10);
      },
      'read transaction count',
      log
    );

    // 6. Slow queries (running > 1s)
    let slowQueries = 0;
    await bestEffort(
      async () => {
        const slowRes = await pool.query(
          "SELECT count(*)::int as slow FROM pg_stat_activity WHERE state <> 'idle' AND (now() - query_start) > interval '1 second'"
        );
        slowQueries = slowRes.rows[0]?.slow || 0;
      },
      'read slow query count',
      log
    );

    // 7. Opens (Table count in database)
    let opens = 0;
    await bestEffort(
      async () => {
        const opensRes = await pool.query(
          "SELECT count(*)::int as count FROM pg_class WHERE relkind = 'r'"
        );
        opens = opensRes.rows[0]?.count || 0;
      },
      'read table count',
      log
    );

    // 8. Open tables (stat tables)
    let openTables = 0;
    await bestEffort(
      async () => {
        const openTablesRes = await pool.query(
          'SELECT count(*)::int as count FROM pg_stat_all_tables'
        );
        openTables = openTablesRes.rows[0]?.count || 0;
      },
      'read stat table count',
      log
    );

    // Server local time
    const timeRes = await pool.query('SELECT now() as server_time');
    const serverTimeRaw = timeRes.rows[0]?.server_time;
    const serverTimeStr = serverTimeRaw
      ? new Date(serverTimeRaw).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
      : 'Unknown';

    const qps = uptimeSeconds > 0 ? parseFloat((questions / uptimeSeconds).toFixed(3)) : 0;

    return {
      host: this.config.host,
      networkType: 'PostgreSQL (TCP/IP)',
      connected: 'Yes',
      realHostname: this.config.host,
      serverOs: os,
      serverVersion: fullVersion || serverVersion,
      port,
      compressedProtocol: 'No',
      unicodeEnabled: 'Yes',
      sslEnabled,
      clientVersion: 'pg (v8.21.0)',
      uptime: uptimeFormatted,
      uptimeSeconds,
      threads,
      questions,
      slowQueries,
      opens,
      flushTables: 0,
      openTables,
      queriesPerSecondAvg: qps,
      serverTime: serverTimeStr,
      serverTimeMs: serverTimeRaw ? new Date(serverTimeRaw).getTime() : Date.now()
    };
  }

  async ping(): Promise<boolean> {
    try {
      this.ensurePool();
      const pool = this.getPoolForDatabase();
      const client = await pool.connect();
      await client.query('SELECT 1');
      client.release();
      return true;
    } catch {
      return false;
    }
  }

  async isPgStatStatementsAvailable(database: string): Promise<boolean> {
    const pool = this.getPoolForDatabase(database);
    const res = await pool.query(`SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements'`);
    return res.rows.length > 0;
  }

  async getTopQueries(
    database: string,
    orderBy: 'total_time' | 'mean_time' | 'calls',
    limit: number
  ): Promise<
    { query: string; calls: number; totalTimeMs: number; meanTimeMs: number; rows: number }[]
  > {
    const pool = this.getPoolForDatabase(database);
    const orderColumn =
      orderBy === 'calls'
        ? 'calls'
        : orderBy === 'mean_time'
          ? 'mean_exec_time'
          : 'total_exec_time';
    const sql = `
      SELECT query, calls, total_exec_time, mean_exec_time, rows
      FROM pg_stat_statements
      ORDER BY ${orderColumn} DESC
      LIMIT $1
    `;
    const res = await pool.query<PgTopQueryRow>(sql, [limit]);
    return res.rows.map(r => ({
      query: r.query,
      calls: Number(r.calls),
      totalTimeMs: Number(r.total_exec_time),
      meanTimeMs: Number(r.mean_exec_time),
      rows: Number(r.rows)
    }));
  }

  createAdminClient(): Client {
    if (!this.config) {
      throw new Error('Database not connected');
    }
    return new Client({
      host: this.config.host,
      port: this.config.port,
      user: this.config.user,
      password: this.password,
      // `currentDatabase` can carry a `::schema` suffix that is not part of the database name.
      database: (this.currentDatabase || this.config.database || 'postgres').split('::')[0],
      ssl: buildSslOptions(this.config),
      stream: pgTunnelStream(this.config)
    });
  }

  async terminate(): Promise<void> {
    if (!this.config || this.activePids.size === 0) return;

    let client: Client | null = null;
    try {
      client = this.createAdminClient();
      await client.connect();
      for (const pid of this.activePids) {
        log.debug('Cancelling query', { pid });
        await client.query('SELECT pg_cancel_backend($1)', [pid]);
      }
    } catch (err) {
      log.error('Failed to cancel query', err);
    } finally {
      if (client) {
        await bestEffort(client.end(), 'close cancel connection', log);
      }
    }
  }

  async cancelQuery(queryId: string): Promise<boolean> {
    const entry = this.activeQueries.get(queryId);
    if (!entry) return false;

    entry.cancelled = true;
    if (!entry.pid || !this.config) return false;

    let adminClient: Client | null = null;
    try {
      adminClient = this.createAdminClient();
      await adminClient.connect();
      log.debug('Cancelling query', { queryId, pid: entry.pid });
      const res = await adminClient.query('SELECT pg_cancel_backend($1) AS cancelled', [entry.pid]);
      // false: the backend was no longer running a statement (it finished a moment ago)
      return res.rows?.[0]?.cancelled === true;
    } catch (err) {
      log.error('Failed to cancel query', err, { queryId, pid: entry.pid });
      return false;
    } finally {
      if (adminClient) {
        await bestEffort(adminClient.end(), 'close cancel connection', log);
      }
    }
  }

  // ── Query execution ───────────────────────

  async query<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
    database?: string,
    onRowBatch?: (rows: T[], set?: number) => void,
    onFields?: (fields: FieldInfo[], set?: number) => void,
    _mode?: 'sql' | 'dsl' | 'esql',
    _targetIndex?: string,
    opts?: QueryExecOptions
  ): Promise<QueryResult<T>> {
    const cleanedSql = commentOutPostgreSqlCliCommands(sql);
    while (this.changeHolding(database)) database = await this.databaseAfterChange(database);
    this.ensurePool();
    if (database && !this.isKnownDatabase(database)) {
      await this.learnDatabase(database, { mayBeSchema: true });
      // Again, and nothing to wait for after it: a drop may have begun during the lookup.
      while (this.changeHolding(database)) database = await this.databaseAfterChange(database);
    }
    const start = Date.now();

    const maxRows = opts?.maxRows;
    const queryId = opts?.queryId;
    const isCapped = typeof maxRows === 'number' && maxRows >= 0;

    let physicalDb = database;
    let schemaName = '';
    if (database && database.includes('::')) {
      const parts = database.split('::');
      physicalDb = parts[0];
      schemaName = parts[1];
    }

    if (physicalDb && this.physicalDatabases.has(physicalDb)) {
      this.currentDatabase = physicalDb;
    }

    const rows: T[] = [];
    let fields: FieldDef[] = [];
    let affectedRows: number | undefined;
    let rowCount = 0;
    let truncated = false;
    let queryRecord:
      | {
          pid: number;
          client: PoolClient | Client;
          cancelled: boolean;
        }
      | undefined;
    // Server-emitted NOTICE / WARNING / INFO messages (RAISE NOTICE, "table … does not exist,
    // skipping", etc.) — surfaced alongside the result instead of silently dropped (P12).
    const messages: string[] = [];

    const handleQueryError = (err: unknown): unknown => {
      enrichPgError(err);
      if (queryRecord?.cancelled && isPgError(err) && err.code === '57014') {
        err.originalCode = err.code;
        err.code = 'ECANCEL';
      }
      return err;
    };

    // Stream rows off the socket as they arrive (via pg's `Query` row events) instead of letting
    // node-postgres buffer the entire result set before we see any of it — mirrors the MySQL
    // adapter's incremental streaming and avoids buffering huge result sets twice in memory.
    const runStreamed = (client: PoolClient | Client): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        let currentBatch: T[] = [];
        let rowFields: FieldDef[] | undefined;
        let rowNames: string[] = [];
        const config: QueryArrayConfig = {
          text: cleanedSql,
          values: params,
          types: pgUserQueryTypes,
          rowMode: 'array'
        };
        const query = new Query<unknown[]>(config);

        // Collect NOTICEs for the duration of this one query, then detach — a pooled client is
        // reused, so a leaked listener would accumulate and bleed messages across queries.
        const onNotice = (n: { severity?: string; message?: string; detail?: string }) => {
          if (!n?.message) return;
          const sev = n.severity || 'NOTICE';
          messages.push(
            n.detail ? `${sev}:  ${n.message}\nDETAIL:  ${n.detail}` : `${sev}:  ${n.message}`
          );
        };
        client.on('notice', onNotice);
        let finished = false;
        const done = (fn: () => void) => {
          if (finished) return;
          finished = true;
          client.removeListener('notice', onNotice);
          fn();
        };

        query.on('row', (values, result) => {
          if (result?.fields && result.fields !== rowFields) {
            rowFields = result.fields;
            rowNames = dedupeColumnNames(rowFields.map(f => f.name));
            if (rowFields.length > 0) fields = rowFields;
          }
          rowCount++;
          if (isCapped && rowCount > maxRows!) {
            truncated = true;
            return;
          }
          const row = rowFromValues(rowNames, values) as T;
          if (onRowBatch) {
            currentBatch.push(row);
            if (currentBatch.length >= 100) {
              onRowBatch(currentBatch);
              currentBatch = [];
            }
          } else {
            rows.push(row);
          }
        });

        query.on('end', result => {
          if (result?.fields?.length) {
            fields = result.fields;
          }
          affectedRows = result?.rowCount ?? undefined;
          if (isCapped && rowCount > maxRows!) {
            rowCount = maxRows!;
            if (affectedRows !== undefined && affectedRows > maxRows!) {
              affectedRows = maxRows;
            }
          }
          if (onRowBatch && currentBatch.length > 0) {
            onRowBatch(currentBatch);
          }
          done(resolve);
        });

        query.on('error', err => done(() => reject(handleQueryError(err))));

        try {
          client.query(query);
        } catch (err) {
          done(() => reject(handleQueryError(err)));
        }
      });

    /**
     * Opens the read-only transaction. The SELECT 1 fixes the transaction mode, so a script that
     * starts with SET TRANSACTION READ WRITE is refused (25001) instead of lifting the guard; the
     * SET LOCALs must be re-issued whenever the transaction is restarted.
     */
    const beginReadOnly = async (client: PoolClient | Client): Promise<void> => {
      await client.query('BEGIN READ ONLY');
      await client.query('SELECT 1');
      const timeoutMs = statementTimeoutMs(this.config);
      if (timeoutMs) {
        await client.query(`SET LOCAL statement_timeout = ${timeoutMs}`);
      }
      if (schemaName) {
        await client.query(`SET LOCAL search_path TO ${this.quoteIdentifier(schemaName)}, public`);
      }
    };

    /**
     * Runs the statement through a server-side cursor so the server stops at `maxRows + 1`.
     * Resolves `false` (and leaves the client clean) when the statement cannot be declared as a
     * cursor (several statements, a data-modifying WITH...): the caller then streams it as usual.
     */
    const runCursor = async (
      client: PoolClient | Client,
      inReadOnlyTx = false
    ): Promise<boolean> => {
      const cursorName = `darang_cur_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const quotedCursor = this.quoteIdentifier(cursorName);
      const querySql = cleanedSql.trim().replace(/;+$/, '');

      const onNotice = (n: { severity?: string; message?: string; detail?: string }) => {
        if (!n?.message) return;
        const sev = n.severity || 'NOTICE';
        messages.push(
          n.detail ? `${sev}:  ${n.message}\nDETAIL:  ${n.detail}` : `${sev}:  ${n.message}`
        );
      };
      client.on('notice', onNotice);

      let cursorDeclared = false;
      let txStarted = false;

      try {
        if (!inReadOnlyTx) {
          await client.query('BEGIN');
          txStarted = true;
        }

        try {
          await client.query(
            `DECLARE ${quotedCursor} NO SCROLL CURSOR WITHOUT HOLD FOR ${querySql}`,
            params
          );
          cursorDeclared = true;
        } catch (declareErr: unknown) {
          if (queryRecord?.cancelled) throw declareErr;
          if (txStarted) {
            await bestEffort(client.query('ROLLBACK'), 'rollback after failed cursor declare', log);
            txStarted = false;
          } else if (inReadOnlyTx) {
            await bestEffort(client.query('ROLLBACK'), 'rollback after failed cursor declare', log);
            await beginReadOnly(client);
          }
          return false;
        }

        const fetchCount = maxRows! + 1;
        const fetchRes = await client.query<unknown[]>({
          text: `FETCH FORWARD ${fetchCount} FROM ${quotedCursor}`,
          types: pgUserQueryTypes,
          rowMode: 'array'
        });

        if (fetchRes?.fields?.length) {
          fields = fetchRes.fields;
          if (onFields) onFields(await this.mapFields(fields, database));
        }

        const names = dedupeColumnNames(fields.map(f => f.name));
        const rawRows = (fetchRes?.rows || []).map(values => rowFromValues(names, values) as T);
        if (rawRows.length > maxRows!) {
          truncated = true;
          const deliveredRows = rawRows.slice(0, maxRows!);
          rowCount = deliveredRows.length;
          affectedRows = deliveredRows.length;
          if (onRowBatch) {
            for (let i = 0; i < deliveredRows.length; i += 100) {
              onRowBatch(deliveredRows.slice(i, i + 100) as T[]);
            }
          } else {
            rows.push(...deliveredRows);
          }
        } else {
          truncated = false;
          rowCount = rawRows.length;
          affectedRows = rawRows.length;
          if (onRowBatch) {
            for (let i = 0; i < rawRows.length; i += 100) {
              onRowBatch(rawRows.slice(i, i + 100) as T[]);
            }
          } else {
            rows.push(...rawRows);
          }
        }

        await client.query(`CLOSE ${quotedCursor}`);
        cursorDeclared = false;

        if (txStarted) {
          await client.query('COMMIT');
          txStarted = false;
        }
        return true;
      } catch (err: unknown) {
        if (cursorDeclared) {
          await bestEffort(client.query(`CLOSE ${quotedCursor}`), 'close cursor', log);
        }
        if (txStarted) {
          await bestEffort(client.query('ROLLBACK'), 'rollback after failed query', log);
        }
        throw handleQueryError(err);
      } finally {
        client.removeListener('notice', onNotice);
      }
    };

    let openTransaction: boolean | undefined;
    const tabId = opts?.background ? undefined : opts?.sessionKey;
    if (this.activeTransaction && !tabId && !opts?.background && !opts?.readOnly) {
      const pid = backendPid(this.activeTransaction);
      if (pid) {
        this.activePids.add(pid);
      }
      if (queryId) {
        queryRecord = { pid: pid ?? 0, client: this.activeTransaction, cancelled: false };
        this.activeQueries.set(queryId, queryRecord);
      }
      try {
        // An explicit user transaction is never wrapped in a cursor (a failed DECLARE would abort
        // it); the streamed path stops delivering rows past the cap instead.
        await runStreamed(this.activeTransaction);
      } finally {
        if (queryId) {
          this.activeQueries.delete(queryId);
        }
        if (pid) {
          this.activePids.delete(pid);
        }
      }
    } else if (opts?.readOnly) {
      const pool = this.getPoolForDatabase(database);
      const client = await pool.connect();
      const pid = backendPid(client);
      if (pid) {
        this.activePids.add(pid);
      }
      if (queryId) {
        queryRecord = { pid: pid ?? 0, client, cancelled: false };
        this.activeQueries.set(queryId, queryRecord);
      }
      let hasError = false;
      try {
        await beginReadOnly(client);
        const handled =
          isCapped && isCursorSupported(cleanedSql) && (await runCursor(client, true));
        if (!handled) {
          await runStreamed(client);
        }
      } catch (err) {
        hasError = true;
        throw err;
      } finally {
        if (queryId) {
          this.activeQueries.delete(queryId);
        }
        if (pid) {
          this.activePids.delete(pid);
        }
        let rollbackOrDiscardFailed = false;
        try {
          await client.query('ROLLBACK');
          try {
            await client.query('DISCARD ALL');
          } catch {
            rollbackOrDiscardFailed = true;
          }
        } catch {
          rollbackOrDiscardFailed = true;
        }
        const shouldDestroy = hasError || rollbackOrDiscardFailed || !!queryRecord?.cancelled;
        client.release(shouldDestroy ? true : undefined);
      }
    } else {
      const pool = this.getPoolForDatabase(database);
      // Limits the user's statement only: reset before the client goes back to
      // the pool, where the explorer's catalog reads would inherit it.
      const timeoutMs = statementTimeoutMs(this.config);
      const searchPath = schemaName ? `${this.quoteIdentifier(schemaName)}, public` : 'DEFAULT';
      const searchPathSql = `SET search_path TO ${searchPath}`;
      const lease = tabId
        ? await this.tabSessions.lease(tabId, {
            pool,
            canStay: !database,
            place: schemaName,
            move: tabClient => tabClient.query(searchPathSql)
          })
        : undefined;
      const client = lease?.client ?? (await pool.connect());
      const pid = backendPid(client);
      if (pid) {
        this.activePids.add(pid);
      }
      if (queryId) {
        queryRecord = { pid: pid ?? 0, client, cancelled: false };
        this.activeQueries.set(queryId, queryRecord);
      }
      try {
        if (!lease?.isHeld) {
          const timeoutSql = timeoutMs ? `; SET statement_timeout = ${timeoutMs}` : '';
          await client.query(`${searchPathSql}${timeoutSql}`);
        }
        // The cursor runs in a transaction of its own, and ending that would end the user's.
        const canUseCursor = isCapped && !isInTransaction(client) && isCursorSupported(cleanedSql);
        const handled = canUseCursor && (await runCursor(client));
        if (!handled) {
          await runStreamed(client);
        }
      } finally {
        if (queryId) {
          this.activeQueries.delete(queryId);
        }
        if (pid) {
          this.activePids.delete(pid);
        }
        // A failed script may have run its first statements, so its text counts too.
        if (lease)
          openTransaction = await lease.finish(
            leavesSessionState(cleanedSql) ? 'settings' : 'nothing'
          );
        else await returnToPool(client, timeoutMs > 0);
      }
    }

    const mappedFields = await this.mapFields(fields, database);

    if (onFields) {
      onFields(mappedFields);
    }

    return {
      rows: onRowBatch ? [] : rows,
      fields: mappedFields,
      affectedRows,
      rowCount,
      executionTimeMs: Date.now() - start,
      sql: cleanedSql,
      messages: messages.length ? messages : undefined,
      truncated: truncated ? true : undefined,
      openTransaction
    };
  }

  async releaseSession(sessionKey: string): Promise<void> {
    this.tabSessions.close(sessionKey);
  }

  async resolveSessionTransaction(sessionKey: string, commit: boolean): Promise<void> {
    await this.tabSessions.resolve(sessionKey, commit);
  }

  // ── Transactions ──────────────────────────

  async beginTransaction(database?: string): Promise<void> {
    while (this.changeHolding(database)) database = await this.databaseAfterChange(database);
    this.ensurePool();
    if (database && !this.isKnownDatabase(database)) {
      await this.learnDatabase(database, { mayBeSchema: false });
      // Again, and nothing to wait for after it: a drop may have begun during the lookup.
      while (this.changeHolding(database)) database = await this.databaseAfterChange(database);
    }
    let schemaName = '';
    if (database && database.includes('::')) {
      schemaName = database.split('::')[1];
    }
    const pool = this.getPoolForDatabase(database);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const timeoutMs = statementTimeoutMs(this.config);
      if (timeoutMs) {
        // SET LOCAL ends with the transaction, so the pooled client comes back clean.
        await client.query(`SET LOCAL statement_timeout = ${timeoutMs}`);
      }
      if (schemaName) {
        // SET LOCAL: reverts automatically when the transaction ends, so the pooled
        // connection isn't left with a mutated search_path.
        await client.query(`SET LOCAL search_path TO ${this.quoteIdentifier(schemaName)}, public`);
      }
    } catch (err) {
      client.release();
      throw err;
    }
    this.activeTransaction = client;
  }

  async commit(): Promise<void> {
    if (!this.activeTransaction) throw new Error('No active transaction');
    try {
      await this.activeTransaction.query('COMMIT');
    } finally {
      this.activeTransaction.release();
      this.activeTransaction = null;
    }
  }

  async rollback(): Promise<void> {
    if (!this.activeTransaction) throw new Error('No active transaction');
    try {
      await this.activeTransaction.query('ROLLBACK');
    } finally {
      this.activeTransaction.release();
      this.activeTransaction = null;
    }
  }

  // ── Dialect helpers ────────────────────────

  quoteIdentifier(name: string): string {
    return `"${name.replace(/"/g, '""')}"`;
  }

  getTypeKeywords(): string[] {
    return [
      'INTEGER',
      'BIGINT',
      'SMALLINT',
      'SERIAL',
      'BIGSERIAL',
      'VARCHAR',
      'TEXT',
      'CHAR',
      'BOOLEAN',
      'BOOL',
      'FLOAT',
      'DOUBLE PRECISION',
      'NUMERIC',
      'DECIMAL',
      'REAL',
      'DATE',
      'TIMESTAMP',
      'TIMESTAMPTZ',
      'TIME',
      'INTERVAL',
      'JSON',
      'JSONB',
      'UUID',
      'BYTEA',
      'ARRAY'
    ];
  }

  // ── Private helpers ────────────────────────

  /**
   * The rename or drop that a call for `database` has to wait for. A call for the changing database, or for none, would
   * reopen it, which makes the server refuse the change, or run in the admin database.
   */
  changeHolding(database?: string): PostgreSQLAdapterCore['exclusiveChange'] {
    const name = database?.split('::')[0];
    return !name || name === this.exclusiveChange?.database ? this.exclusiveChange : undefined;
  }

  private isKnownDatabase(database: string): boolean {
    return this.physicalDatabases.has(database.split('::')[0]);
  }

  /**
   * Looks up a database made outside this connection: the pool router sends a call for a name it does not know to the current
   * database. It asks on a client of its own, so it neither runs inside an open transaction nor waits for a drop to end.
   */
  async learnDatabase(database: string, { mayBeSchema }: { mayBeSchema: boolean }): Promise<void> {
    const [name, schema] = database.split('::');
    const { rows } = await this.getPoolForDatabase().query(
      'SELECT 1 FROM pg_database WHERE datname = $1',
      [name]
    );
    if (rows.length > 0) this.physicalDatabases.add(name);
    else if (schema !== undefined || !mayBeSchema) {
      throw new Error(`The database "${name}" does not exist on this server.`);
    }
  }

  /** Where a call for `database` goes once that change is over. Another one may have begun by then: check again. */
  async databaseAfterChange(database?: string): Promise<string | undefined> {
    const change = this.changeHolding(database);
    if (!change) return database;
    const [name, schema] = database?.split('::') ?? [];
    const currentName = await change.done;
    if (!name) return database;
    // The pool router sends a call for a database it does not know to the current one.
    if (currentName === undefined) throw new Error(`database "${name}" does not exist`);
    return schema === undefined ? currentName : `${currentName}::${schema}`;
  }

  ensurePool(): void {
    if (!this.config) throw new Error('PostgreSQL adapter not connected. Call connect() first.');
  }

  getPoolForDatabase(dbName?: string): Pool {
    this.ensurePool();
    let physicalDb = dbName;
    if (dbName && dbName.includes('::')) {
      physicalDb = dbName.split('::')[0];
    }
    const currentDb = this.currentDatabase || this.config!.database || 'postgres';
    let targetDb = currentDb;
    if (physicalDb && this.physicalDatabases.has(physicalDb)) {
      targetDb = physicalDb;
    }

    let pool = this.pools.get(targetDb);
    if (!pool) {
      pool = new Pool({
        host: this.config!.host,
        port: this.config!.port,
        user: this.config!.user,
        password: this.password,
        database: targetDb,
        ssl: buildSslOptions(this.config!),
        stream: pgTunnelStream(this.config!),
        max: 10,
        idleTimeoutMillis: 30000,
        ...buildPgSessionOptions(this.config!)
      });
      pool.on('error', err => {
        log.error('Unexpected error on idle client', err, { database: targetDb });
      });
      // The pool only listens to idle clients. One that is checked out and between two statements (a backup session, an
      // open transaction) would raise an uncaught error when its connection drops, and end the whole worker.
      pool.on('connect', client => {
        client.on('error', err => {
          log.warn('A connection was lost', { database: targetDb, reason: errorMessage(err) });
        });
      });
      const others = [...this.pools].filter(([name]) => name !== currentDb).map(([, p]) => p);
      void bestEffort(closeIdleClients([...others, pool]), 'close idle connections', log);
    }
    // In the order of use, which `closeIdleClients` goes by.
    this.pools.delete(targetDb);
    this.pools.set(targetDb, pool);
    return pool;
  }

  async mapFields(fields: PgResultField[], database?: string): Promise<FieldInfo[]> {
    if (!fields || !Array.isArray(fields)) return [];
    const tableOids = Array.from(new Set(fields.map(f => f.tableID).filter(oid => oid && oid > 0)));
    const metadataMap = new Map<
      string,
      { tableName: string; schemaName: string; columnName: string }
    >();

    // OIDs the static map doesn't cover — custom enum/composite/domain types, their arrays, and
    // rarer builtins that would otherwise render as UNKNOWN (P16). Resolve them from pg_type.
    const unknownTypeOids = Array.from(
      new Set(
        fields
          .map(f => f.dataTypeID)
          .filter((oid): oid is number => typeof oid === 'number' && oid > 0 && !(oid in OID_MAP))
      )
    );
    const typeNameMap = new Map<number, string>();
    if (unknownTypeOids.length > 0) {
      try {
        const pool = this.getPoolForDatabase(database);
        const res = await pool.query<PgTypeNameRow>(
          `SELECT t.oid AS oid, t.typcategory AS category,
                  format_type(t.oid, NULL) AS name,
                  format_type(t.typelem, NULL) AS elem_name
           FROM pg_type t WHERE t.oid = ANY($1)`,
          [unknownTypeOids]
        );
        for (const r of res.rows) {
          const name =
            r.category === 'A' && r.elem_name ? `${r.elem_name}[]` : (r.name ?? undefined);
          if (name) typeNameMap.set(Number(r.oid), name);
        }
      } catch (err) {
        log.warn('Failed to resolve result-column type OIDs', err);
      }
    }

    if (tableOids.length > 0) {
      try {
        const sql = `
          SELECT
            c.oid AS table_id,
            c.relname AS table_name,
            n.nspname AS schema_name,
            a.attnum AS column_id,
            a.attname AS column_name
          FROM pg_class c
          JOIN pg_namespace n ON c.relnamespace = n.oid
          JOIN pg_attribute a ON a.attrelid = c.oid
          WHERE c.oid = ANY($1)
        `;
        const pool = this.getPoolForDatabase(database);
        const res = await pool.query<PgColumnOriginRow>(sql, [tableOids]);

        for (const r of res.rows) {
          metadataMap.set(`${r.table_id}\x00${r.column_id}`, {
            tableName: r.table_name,
            schemaName: r.schema_name,
            columnName: r.column_name
          });
        }
      } catch (err) {
        log.warn('Failed to fetch catalog column metadata', err);
      }
    }

    const names = dedupeColumnNames(fields.map(f => f.name));
    return fields.map((f, index) => {
      const meta = metadataMap.get(`${f.tableID}\x00${f.columnID}`);
      const orgName = meta?.columnName ?? f.name;
      const orgTable = meta?.tableName ?? '';
      const schemaName = meta?.schemaName ?? '';
      const isExpression = !meta;

      const type =
        OID_MAP[f.dataTypeID] ?? typeNameMap.get(f.dataTypeID)?.toUpperCase() ?? 'UNKNOWN';
      const temporal = pgTemporalKind(f.dataTypeID);

      return {
        name: names[index],
        type,
        nullable: true,
        orgName,
        orgTable,
        database: schemaName,
        isPrimaryKey: false,
        isAutoIncrement: false,
        isExpression,
        isEditable: false,
        ...(temporal ? { temporal } : {})
      } satisfies FieldInfo;
    });
  }

  // getDatabases is implemented in PostgreSQLAdapter.schema.ts but called from connect() above;
  // declared here so TypeScript knows it exists on `this` within this class's own methods.
  declare getDatabases: () => Promise<string[]>;
}
