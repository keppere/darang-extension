// ──────────────────────────────────────────────
// MySQLAdapterCore — connection lifecycle, transactions, the SQL execution engine, and dialect
// helpers shared by every other MySQLAdapter.*.ts file. Every other file's methods are typed
// `this: MySQLAdapter` (the fully composed class from MySQLAdapter.ts) and rely on this class
// for connection state.
// ──────────────────────────────────────────────

import * as fs from 'fs';
import * as crypto from 'crypto';
import { connectTimeoutMs } from '@host/worker/dialect';
import { connect as netConnect, isIP, type Socket } from 'net';
import type { Connection as CallbackConnection } from 'mysql2';
import mysql, {
  type Pool,
  type PoolConnection,
  type FieldPacket,
  type ResultSetHeader,
  type RowDataPacket
} from 'mysql2/promise';
import type { ConnectionConfig, DbServerStats } from '@shared/types/connection.types';
import type { QueryResult, FieldInfo } from '@shared/types/query.types';
import type {
  QueryExecOptions,
  ReadSnapshotOptions,
  WriteSessionOptions
} from '@host/worker/dialect';
import { queryFileStatement } from './fileStatement';
import {
  CHANGES_SESSION_TIME_ZONE,
  mysqlTemporalKind,
  resolveMysqlSessionZone,
  userQueryOptions
} from './mysqlValues';
import { errorCode, errorMessage } from '@shared/utils/errors';
import { bestEffort } from '@shared/utils/async';
import { dedupeColumnNames, rowFromValues } from '@shared/utils/resultColumns';
import { log as rootLog } from '@host/worker/log';
import { TabSessions, type LeftOnSession } from '@host/worker/tabSessions';
import { fullTableOf, isServerFull } from './fullTable';
import { readLatLongSrids } from './geometry';
import { splitMysqlScript, type MysqlScriptPlan } from './mysqlScript';
import { changesDatabase, leavesSessionState, mayOpenTransaction } from './sessionState';
import { currentDatabaseOf, mysqlSessionDriver, returnToPool } from './tabSessions';

const log = rootLog.child('mysql');

/** The session's own sql_mode without ANSI_QUOTES (and the ANSI shorthand that brings it back), so SHOW CREATE always quotes with backticks. */
export const MYSQL_SNAPSHOT_SQL_MODE =
  "SET SESSION sql_mode = TRIM(BOTH ',' FROM REPLACE(REPLACE(CONCAT(',', @@SESSION.sql_mode, ','), ',ANSI_QUOTES,', ','), ',ANSI,', ','))";

const SNAPSHOT_TIMEOUT_MS = 6 * 60 * 60 * 1000; // 6 hours safety timeout

// mysql2 FieldPacket flag bitmask constants
const FLAG_NOT_NULL = 1;
const FLAG_PRI_KEY = 2;
const FLAG_AUTO_INCREMENT = 512;
const FLAG_ENUM = 256;
const FLAG_SET = 2048;

/** An error with the driver-style `code`, as the worker forwards it. */
type CodedError = Error & { code?: string };

function createCancelError(cause?: unknown): CodedError {
  const err: CodedError = new Error('Query execution was interrupted');
  err.code = 'ECANCEL';
  if (cause !== undefined) err.cause = cause;
  return err;
}

interface ServerVariablesRow extends RowDataPacket {
  version?: string;
  os?: string;
  port?: string | number;
  hostname?: string;
}

interface StatusRow extends RowDataPacket {
  Variable_name: string;
  Value: string;
}

interface ServerTimeRow extends RowDataPacket {
  server_time?: string | number | Date;
}

/** The two servers share their error numbers below this one. */
const FIRST_OWN_MARIADB_ERRNO = 1900;

/** The server's own errors have a number. A failure of the network has none, or a negative one from the system. */
const isServerError = (err: unknown): boolean => {
  const { sqlState, errno } = (err ?? {}) as { sqlState?: string; errno?: unknown };
  return !!sqlState || (typeof errno === 'number' && errno > 0);
};

/** Append MySQL's error code + SQLSTATE to a driver error's message so the
 *  results panel shows e.g. `Table 'x' doesn't exist (ER_NO_SUCH_TABLE 1146, SQLSTATE 42S02)`. */
export function enrichMysqlError(err: unknown, isMariaDB = false): Error {
  const e = err as {
    message?: string;
    sqlMessage?: string;
    code?: string;
    errno?: number;
    sqlState?: string;
  };
  const base = e?.sqlMessage || e?.message || String(err);
  // The driver names an error from MySQL's list, where MariaDB's own numbers mean something else.
  const isNamed = !(isMariaDB && (e?.errno ?? 0) >= FIRST_OWN_MARIADB_ERRNO);
  const bits = [isNamed && e?.code, e?.errno, e?.sqlState && `SQLSTATE ${e.sqlState}`].filter(
    Boolean
  );
  const out = new Error(bits.length ? `${base} (${bits.join(', ')})` : base);
  if (isNamed && e?.code) (out as { code?: string }).code = e.code;
  return out;
}

/**
 * Builds the `ssl` option mysql2's createPool/createConnection expects, from either the modern
 * SslConfig shape or the legacy boolean. Certificate files are read eagerly so a
 * missing/unreadable file surfaces as a clear connection error, not a cryptic TLS failure.
 *
 * `mode: 'require'` and the legacy `ssl: true` both keep the previous behavior — encrypted
 * channel, no certificate validation. `verify-ca` validates the certificate chain against the
 * CA but not the hostname (matching libpq's `verify-ca`); `verify-full` validates both.
 * (see issue #53)
 *
 * Unlike Node's `tls` (and `pg`), mysql2 never checks the hostname on its own and ignores a
 * `checkServerIdentity` passed here: it checks the certificate against `host` only when
 * `verifyIdentity` is set. The name it checks is `host` — see `mysqlEndpoint` for tunnels.
 */
export function buildMysqlSslOptions(
  config: ConnectionConfig
):
  | { ca?: string; cert?: string; key?: string; rejectUnauthorized: boolean; verifyIdentity?: true }
  | undefined {
  if (config.sslConfig) {
    const { mode, caCertPath, clientCertPath, clientKeyPath } = config.sslConfig;
    if (mode === 'disable') return undefined;
    const opts: {
      ca?: string;
      cert?: string;
      key?: string;
      rejectUnauthorized: boolean;
      verifyIdentity?: true;
    } = { rejectUnauthorized: mode === 'verify-ca' || mode === 'verify-full' };
    if (mode === 'verify-full') opts.verifyIdentity = true;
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

/**
 * Where mysql2 connects. Normally the configured host and port.
 *
 * Through an SSH tunnel the configured host is the tunnel's local listener
 * (127.0.0.1) and `tlsServername` the real server. mysql2 takes the TLS server
 * name — the one `verify-full` checks the certificate against — from `host`,
 * and sends none at all for an IP. So a tunnelled connection names the real
 * server as `host` and hands mysql2 a socket to the tunnel instead.
 *
 * A server known by its IP address gets no server name from mysql2, and Node then
 * checks the certificate against the host of the socket, or `localhost` when the socket
 * has none, as one opened to an IP address. `namedSocket` gives it the address.
 */
export function mysqlEndpoint(config: ConnectionConfig): {
  host: string;
  port: number;
  stream?: () => Socket;
} {
  const { host, port, tunnelSocketPath } = config;
  const checksName = config.sslConfig?.mode === 'verify-full';
  // Through an SSH tunnel, always its socket — never the host directly.
  if (tunnelSocketPath && !config.tlsServername) {
    return { host, port, stream: () => netConnect({ path: tunnelSocketPath }) };
  }
  if (!config.tlsServername) {
    if (!checksName || !isIP(host)) return { host, port };
    return {
      host,
      port,
      stream: () => namedSocket(netConnect({ host, port, noDelay: true, keepAlive: true }), host)
    };
  }
  const servername = config.tlsServername;
  return {
    host: servername,
    port,
    // Through an SSH tunnel: its private socket. mysql2 sets no-delay only on
    // sockets it opens itself.
    stream: () =>
      namedSocket(
        tunnelSocketPath
          ? netConnect({ path: tunnelSocketPath })
          : netConnect({ host, port, noDelay: true }),
        servername
      )
  };
}

/** Node's own field for the host of a socket: `tls.connect` checks the certificate against it when it is given no name. */
function namedSocket(socket: Socket, host: string): Socket {
  return Object.assign(socket, { _host: host });
}

export function commentOutMySQLCliCommands(sql: string): string {
  return sql
    .replace(/^[ \t]*(delimiter)\b/gim, (match, p1) => match.replace(p1, '--limiter'))
    .replace(/^[ \t]*(source)\b/gim, (match, p1) => match.replace(p1, '--ource'))
    .replace(/^[ \t]*(\\!)/gm, '--!');
}

/**
 * Returns true when the SQL is a compound DDL statement
 * (CREATE EVENT / TRIGGER / PROCEDURE / FUNCTION) whose body contains a
 * BEGIN...END block with embedded semicolons.  Such statements cannot be sent
 * through the pool (multipleStatements: false) without triggering
 * ER_PARSE_ERROR, so they must go through queryCompound instead.
 */
export function isCompoundDDL(sql: string): boolean {
  // Strip comments (block comments, double dash comments, hash comments)
  const clean = sql
    .replace(/\/\*[\s\S]*?\*\//g, '') // strip /* block comments */
    .replace(/--.*$/gm, '') // strip -- line comments
    .replace(/#.*$/gm, '') // strip # line comments
    .trim();

  if (
    !/^CREATE\s+(?:OR\s+REPLACE\s+)?(DEFINER\s*=\s*[\s\S]+?\s+)?(EVENT|TRIGGER|PROCEDURE|FUNCTION)\b/i.test(
      clean
    )
  ) {
    return false;
  }
  // Must contain BEGIN and at least one semicolon inside the body
  return /\bBEGIN\b[\s\S]*;[\s\S]*\bEND\b/i.test(clean);
}

/**
 * Converts a MySQL BIT value (returned by mysql2 as a Buffer) into an unsigned integer.
 * Values <= Number.MAX_SAFE_INTEGER are returned as numbers; larger values are returned
 * as decimal digit strings. Null/undefined stay null/undefined.
 */
export function convertBitBuffer(buf: unknown): unknown {
  if (buf === null || buf === undefined) return buf;
  if (Buffer.isBuffer(buf)) {
    let n = 0n;
    for (let i = 0; i < buf.length; i++) {
      n = (n << 8n) | BigInt(buf[i]);
    }
    if (n <= BigInt(Number.MAX_SAFE_INTEGER)) {
      return Number(n);
    }
    return n.toString();
  }
  if (typeof buf === 'bigint') {
    if (buf <= BigInt(Number.MAX_SAFE_INTEGER)) {
      return Number(buf);
    }
    return buf.toString();
  }
  return buf;
}

/**
 * Where and as whom mysql2 logs in; every connection the adapter opens uses it.
 *
 * MySQL 8 logs in with `caching_sha2_password`. Without TLS, the first login since the server started encrypts the
 * password with a key it asks the server for. mysql2 refuses to ask unless told to, because someone on the network path
 * could answer with their own key. A connection set to use no TLS has accepted an open network path.
 */
export function mysqlLogin(config: ConnectionConfig, password: string) {
  const ssl = buildMysqlSslOptions(config);
  return {
    ...mysqlEndpoint(config),
    user: config.user,
    password,
    ssl,
    allowPublicKeyRetrieval: !ssl
  };
}

interface ActiveQuery {
  threadId: number;
  cancelled: boolean;
  /** Settles when the `KILL QUERY` of a cancel is done: one that is still on its way would stop the next statement. */
  stopping?: Promise<boolean>;
}

/** How one statement uses its connection. */
interface ConnectionUse {
  skipUse?: boolean;
  skipSessionZone?: boolean;
  /** The connection is needed afterwards: a statement that is stopped is read to its end, not cut off with the connection. */
  isKept?: boolean;
  /** See `QueryExecOptions.isFileText`. */
  isFileText?: boolean;
}

export class MySQLAdapterCore {
  readonly dialect = 'mysql' as const;
  isMariaDB = false;
  /** See `geometryText`. */
  private latLongSrids: ReadonlySet<number> = new Set();

  pool: Pool | null = null;
  activeTransaction: PoolConnection | null = null;
  readonly tabSessions = new TabSessions(mysqlSessionDriver);
  /** The threads of the statements that run on the kept connection of their tab, by tab. */
  private readonly runningInTabs = new Map<string, number>();
  config: ConnectionConfig | null = null;
  password = '';
  activeThreadIds = new Set<number>();
  /** Session `time_zone` per connection, for TIMESTAMP results (see sessionZoneForResult). */
  private sessionZones = new WeakMap<object, string>();
  activeQueries = new Map<string, ActiveQuery>();
  snapshotSessions = new Map<string, { conn: PoolConnection; timer: NodeJS.Timeout }>();
  writeSessions = new Map<string, { conn: PoolConnection; timer: NodeJS.Timeout }>();

  async connect(config: ConnectionConfig, password: string): Promise<void> {
    this.config = config;
    this.password = password;
    this.pool = mysql.createPool({
      ...mysqlLogin(config, password),
      database: config.database,
      waitForConnections: true,
      connectionLimit: 10,
      queueLimit: 0,
      connectTimeout: connectTimeoutMs(config),
      enableKeepAlive: true,
      keepAliveInitialDelay: 10000,
      multipleStatements: false, // prevent SQL injection via multiple statements
      supportBigNumbers: true,
      bigNumberStrings: false
    });

    // Verify the connection is valid and throw if it fails
    try {
      const conn = await this.pool.getConnection();
      await conn.ping();
      conn.release();
      await this.getVersion();
      if (!this.isMariaDB) {
        const srids = await bestEffort(readLatLongSrids(this.pool), 'read the axis orders', log);
        this.latLongSrids = srids ?? new Set();
      }
    } catch (err) {
      const { isMariaDB } = this;
      await this.disconnect();
      // A failure of the network says all in its message.
      throw isServerError(err) ? enrichMysqlError(err, isMariaDB) : err;
    }
  }

  async disconnect(): Promise<void> {
    for (const [snapshotId] of Array.from(this.snapshotSessions.entries())) {
      await bestEffort(this.endReadSnapshot(snapshotId), 'end read snapshot', log);
    }
    this.snapshotSessions.clear();
    for (const [sessionId] of Array.from(this.writeSessions.entries())) {
      await bestEffort(this.endWriteSession(sessionId), 'end write session', log);
    }
    this.writeSessions.clear();
    this.tabSessions.closeAll();
    if (this.activeTransaction) {
      await this.activeTransaction.rollback();
      this.activeTransaction.release();
      this.activeTransaction = null;
    }
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
    this.config = null;
    this.password = '';
    this.isMariaDB = false;
    this.activeThreadIds.clear();
    this.activeQueries.clear();
  }

  async getVersion(): Promise<string> {
    try {
      const result = await this.query<{ version: string }>('SELECT VERSION() as version');
      const version = result.rows[0]?.version || 'Unknown';
      // The comment names the server behind a proxy that masks the version string. Not every
      // MySQL-compatible endpoint has the variable, and a missing one must not lose the version.
      let comment = '';
      try {
        const c = await this.query<{ comment: string }>('SELECT @@version_comment as comment');
        comment = c.rows[0]?.comment || '';
      } catch {
        // keep the version alone
      }
      this.isMariaDB = `${version} ${comment}`.toLowerCase().includes('mariadb');
      if (this.isMariaDB && !version.toLowerCase().includes('mariadb') && comment) {
        return `${version} (${comment})`;
      }
      return version;
    } catch {
      return 'Unknown';
    }
  }

  async getServerStats(_database?: string): Promise<DbServerStats> {
    if (!this.pool || !this.config) {
      throw new Error('Database not connected');
    }

    // 1. Query variables: version, os, port, hostname
    const [varRows] = await this.pool.query<ServerVariablesRow[]>(
      'SELECT @@version as version, @@version_compile_os as os, @@port as port, @@hostname as hostname'
    );
    const vars: ServerVariablesRow | Record<string, never> = varRows[0] || {};

    // 2. Query status variables
    const [statusRows] = await this.pool.query<StatusRow[]>(
      "SHOW GLOBAL STATUS WHERE Variable_name IN ('Uptime', 'Threads_connected', 'Questions', 'Slow_queries', 'Opened_tables', 'Flush_commands', 'Open_tables', 'Ssl_cipher')"
    );
    const statusMap: Record<string, string> = {};
    for (const r of statusRows) {
      statusMap[r.Variable_name] = r.Value;
    }

    // 3. Query server time
    const [timeRows] = await this.pool.query<ServerTimeRow[]>('SELECT NOW() as server_time');
    const serverTimeRaw = timeRows[0]?.server_time;
    const serverTimeStr = serverTimeRaw
      ? new Date(serverTimeRaw).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
      : 'Unknown';

    // Process variables
    const uptimeSeconds = parseInt(statusMap['Uptime'] || '0', 10);

    // Format Uptime: e.g. "87 days, 13:20:39"
    const days = Math.floor(uptimeSeconds / 86400);
    const hours = Math.floor((uptimeSeconds % 86400) / 3600);
    const minutes = Math.floor((uptimeSeconds % 3600) / 60);
    const seconds = uptimeSeconds % 60;

    let uptimeFormatted = '';
    if (days > 0) uptimeFormatted += `${days} days, `;
    uptimeFormatted += `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;

    const questions = parseInt(statusMap['Questions'] || '0', 10);
    const qps = uptimeSeconds > 0 ? parseFloat((questions / uptimeSeconds).toFixed(3)) : 0;

    return {
      host: this.config.host,
      networkType: 'MariaDB or MySQL (TCP/IP)',
      connected: 'Yes',
      realHostname: vars.hostname || 'Unknown',
      serverOs: vars.os || 'Unknown',
      serverVersion: vars.version || 'Unknown',
      // The port this connection uses: the server reports its own (3306 inside a container, or
      // behind a port mapping or tunnel), which is not what the user connected to.
      port: this.config?.port || parseInt(String(vars.port || '3306'), 10),
      compressedProtocol: 'No',
      unicodeEnabled: 'Yes',
      sslEnabled: statusMap['Ssl_cipher'] ? 'Yes' : 'No',
      clientVersion: 'mysql2 (v3.10.0)',
      uptime: uptimeFormatted,
      uptimeSeconds,
      threads: parseInt(statusMap['Threads_connected'] || '0', 10),
      questions,
      slowQueries: parseInt(statusMap['Slow_queries'] || '0', 10),
      opens: parseInt(statusMap['Opened_tables'] || '0', 10),
      flushTables: parseInt(statusMap['Flush_commands'] || '0', 10),
      openTables: parseInt(statusMap['Open_tables'] || '0', 10),
      queriesPerSecondAvg: qps,
      serverTime: serverTimeStr,
      serverTimeMs: serverTimeRaw ? new Date(serverTimeRaw).getTime() : Date.now()
    };
  }

  async terminate(): Promise<void> {
    if (!this.config || this.activeThreadIds.size === 0) return;

    // Create a temporary, raw connection to ensure it doesn't block on a busy pool
    const tempConn = await mysql.createConnection({
      ...mysqlLogin(this.config, this.password),
      database: this.config.database,
      supportBigNumbers: true,
      bigNumberStrings: false
    });

    try {
      for (const threadId of this.activeThreadIds) {
        log.debug('Killing query thread', { threadId });
        await tempConn.query(`KILL QUERY ${threadId}`);
      }
    } catch (err) {
      log.error('Failed to kill query', err);
    } finally {
      await tempConn.end();
    }
  }

  async killThread(threadId: number): Promise<void> {
    if (!this.config || !threadId) return;

    const tempConn = await mysql.createConnection({
      ...mysqlLogin(this.config, this.password),
      database: this.config.database,
      connectTimeout: connectTimeoutMs(this.config),
      supportBigNumbers: true,
      bigNumberStrings: false
    });

    try {
      await tempConn.query(`KILL QUERY ${threadId}`);
    } finally {
      await bestEffort(tempConn.end(), 'close KILL connection', log);
    }
  }

  async cancelQuery(queryId: string): Promise<boolean> {
    const record = this.activeQueries.get(queryId);
    // No thread id (the driver did not report one): nothing can be killed, so nothing was cancelled.
    if (!record || !record.threadId) return false;
    record.cancelled = true;
    record.stopping = this.killThread(record.threadId).then(
      () => true,
      () => {
        record.cancelled = false;
        return false;
      }
    );
    return record.stopping;
  }

  async ping(): Promise<boolean> {
    try {
      this.ensurePool();
      const conn = await this.pool!.getConnection();
      await conn.ping();
      conn.release();
      return true;
    } catch {
      return false;
    }
  }

  // ── Query execution ───────────────────────

  async query<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
    database?: string,
    onRowBatch?: (rows: T[], set?: number) => void,
    onFields?: (fields: FieldInfo[]) => void,
    _mode?: 'sql' | 'dsl' | 'esql',
    _targetIndex?: string,
    opts?: QueryExecOptions
  ): Promise<QueryResult<T>> {
    const cleanedSql = opts?.isFileText ? sql : commentOutMySQLCliCommands(sql);
    // The runner of the file has split it, by the rules of the file's own session.
    const plan: MysqlScriptPlan = opts?.isFileText ? { kind: 'single' } : splitMysqlScript(sql);

    if (plan.kind === 'empty') {
      return {
        rows: [],
        fields: [],
        affectedRows: 0,
        rowCount: 0,
        insertId: undefined,
        executionTimeMs: 0,
        sql: cleanedSql
      };
    }

    if (plan.kind === 'multi' && params.length > 0) {
      throw new Error('Query parameters are only supported for a single statement.');
    }

    const singleSql =
      plan.kind === 'single-rewritten' ? commentOutMySQLCliCommands(plan.sql) : cleanedSql;

    const runOn = (
      conn: PoolConnection,
      queryRecord: ActiveQuery | undefined,
      destroyAfterwards?: () => void
    ) => {
      const execOpts = { isKept: !destroyAfterwards, isFileText: opts?.isFileText };
      return plan.kind === 'multi'
        ? this.executeScriptOnConnection<T>(
            conn,
            plan.statements,
            plan.hasDelimiter,
            cleanedSql,
            database,
            onRowBatch,
            onFields,
            opts,
            queryRecord,
            destroyAfterwards,
            execOpts
          )
        : this.executeOnConnection<T>(
            conn,
            singleSql,
            params,
            database,
            onRowBatch,
            onFields,
            opts,
            queryRecord,
            destroyAfterwards,
            execOpts
          );
    };
    // Before the compound DDL below: on a connection of its own that would wait for the locks of the tab's transaction.
    if (opts?.sessionKey && !opts.background && !opts.readOnly) {
      return this.queryInTab(opts.sessionKey, cleanedSql, opts.queryId, runOn);
    }

    // Auto-route compound DDL (CREATE EVENT/TRIGGER/PROCEDURE/FUNCTION with a
    // BEGIN...END body) through a dedicated multipleStatements connection so
    // that the semicolons inside the body don't cause ER_PARSE_ERROR.
    // This transparently handles pasted mysqldump-style scripts.
    if (
      plan.kind !== 'multi' &&
      !opts?.readOnly &&
      params.length === 0 &&
      isCompoundDDL(singleSql)
    ) {
      await this.queryCompound(singleSql, database);
      return {
        rows: [],
        fields: [],
        affectedRows: 0,
        rowCount: 0,
        insertId: undefined,
        executionTimeMs: 0,
        sql: singleSql
      };
    }

    this.ensurePool();
    const isTx = !!this.activeTransaction && !opts?.background && !opts?.readOnly;
    const conn = isTx ? this.activeTransaction! : await this.pool!.getConnection();
    const queryId = opts?.queryId;
    let queryRecord: ActiveQuery | undefined;
    if (queryId) {
      queryRecord = { threadId: conn.threadId ?? 0, cancelled: false };
      this.activeQueries.set(queryId, queryRecord);
    }
    let shouldDestroyConnection = false;
    let previousReadOnly = false;
    let sessionFlagSet = false;
    try {
      if (opts?.readOnly) {
        // SET SESSION, not START TRANSACTION READ ONLY: DDL commits implicitly and would run
        // outside a read-only transaction, while the session flag refuses it (1792) as well as
        // temporary tables. The previous value is restored below, or the connection is destroyed.
        previousReadOnly = await this.readSessionReadOnly(conn);
        await conn.query('SET SESSION TRANSACTION READ ONLY');
        sessionFlagSet = true;
        await conn.query('START TRANSACTION');
      }
      return await runOn(conn, queryRecord, () => {
        shouldDestroyConnection = true;
      });
    } catch (err) {
      if (opts?.readOnly) {
        shouldDestroyConnection = true;
      }
      if (queryRecord?.cancelled && (err as CodedError)?.code !== 'ECANCEL') {
        shouldDestroyConnection = true;
        throw createCancelError(err);
      }
      throw err;
    } finally {
      if (queryId) {
        this.activeQueries.delete(queryId);
      }
      // A connection that is going to be destroyed anyway is not asked to roll back: the server
      // aborts the transaction when the socket closes, and a killed or stalled one would only
      // add a round trip before the error reaches the caller.
      if (opts?.readOnly && !shouldDestroyConnection && !queryRecord?.cancelled) {
        try {
          await conn.query('ROLLBACK');
          if (sessionFlagSet) {
            await conn.query(
              previousReadOnly
                ? 'SET SESSION TRANSACTION READ ONLY'
                : 'SET SESSION TRANSACTION READ WRITE'
            );
          }
        } catch {
          // A connection that may still be read-only must never go back to the pool.
          shouldDestroyConnection = true;
        }
      }
      if (queryRecord?.cancelled) {
        shouldDestroyConnection = true;
      }
      if (!isTx) {
        if (shouldDestroyConnection || (!opts?.readOnly && leavesSessionState(cleanedSql))) {
          conn.destroy();
        } else if (!opts?.readOnly && mayOpenTransaction(cleanedSql)) {
          await returnToPool(conn);
        } else {
          conn.release();
        }
      }
    }
  }

  /** Runs a statement of a tab on the connection the tab keeps, or on one it may keep afterwards. */
  private async queryInTab<T>(
    tabId: string,
    sql: string,
    queryId: string | undefined,
    runOn: (conn: PoolConnection, queryRecord?: ActiveQuery) => Promise<QueryResult<T>>
  ): Promise<QueryResult<T>> {
    this.ensurePool();
    const lease = await this.tabSessions.lease(tabId, { pool: this.pool! });
    const threadId = lease.client.threadId ?? 0;
    const queryRecord: ActiveQuery | undefined = queryId
      ? { threadId, cancelled: false }
      : undefined;
    if (queryId && queryRecord) this.activeQueries.set(queryId, queryRecord);
    if (lease.isHeld) this.runningInTabs.set(tabId, threadId);
    // A failed script may have run its first statements, so its text counts too.
    let left: LeftOnSession = leavesSessionState(sql) ? 'settings' : 'nothing';
    let openTransaction = false;
    let sessionDatabase: string | undefined;
    let result: QueryResult<T>;
    try {
      result = await runOn(lease.client, queryRecord);
      if (changesDatabase(sql)) {
        sessionDatabase = await bestEffort(
          currentDatabaseOf(lease.client),
          'read the database a tab moved to',
          log
        );
      }
      // LAST_INSERT_ID() in the next run is the id of this one on the same connection only.
      if (left === 'nothing' && result.insertId) left = 'trace';
    } catch (err) {
      if (queryRecord?.cancelled && errorCode(err) !== 'ECANCEL') throw createCancelError(err);
      throw err;
    } finally {
      if (queryId) this.activeQueries.delete(queryId);
      await queryRecord?.stopping;
      this.runningInTabs.delete(tabId);
      openTransaction = await lease.finish(left);
    }
    return { ...result, openTransaction, ...(sessionDatabase ? { sessionDatabase } : {}) };
  }

  async releaseSession(sessionKey: string): Promise<void> {
    const threadId = this.runningInTabs.get(sessionKey);
    this.tabSessions.close(sessionKey);
    // The server goes on with a statement whose connection is gone, and holds the locks of its transaction until the end.
    if (threadId) await bestEffort(this.killThread(threadId), 'stop the statement of a tab', log);
  }

  async resolveSessionTransaction(sessionKey: string, commit: boolean): Promise<void> {
    await this.tabSessions.resolve(sessionKey, commit);
  }

  private async executeScriptOnConnection<T = Record<string, unknown>>(
    conn: PoolConnection,
    statements: string[],
    hasDelimiter: boolean,
    originalSql: string,
    database?: string,
    onRowBatch?: (rows: T[], set?: number) => void,
    onFields?: (fields: FieldInfo[]) => void,
    opts?: QueryExecOptions,
    queryRecord?: ActiveQuery,
    onDestroyConnection?: () => void,
    execOpts?: ConnectionUse
  ): Promise<QueryResult<T>> {
    const scriptStart = Date.now();
    // Apply initial database once so an in-script `USE other_db;` is not overwritten on the next statement.
    if (database) await conn.query(`USE ${this.quoteIdentifier(database)}`);

    let totalAffectedRows: number | undefined;
    let lastResult: QueryResult<T> | undefined;
    const discardBatch = () => {};

    for (let i = 0; i < statements.length; i++) {
      if (queryRecord?.cancelled) {
        if (onDestroyConnection) onDestroyConnection();
        throw createCancelError();
      }
      const rawStmt = statements[i];
      const stmtSql = hasDelimiter ? commentOutMySQLCliCommands(rawStmt) : rawStmt;
      const isLast = i === statements.length - 1;

      // Only the final statement delivers rows/fields and enforces maxRows; intermediate SELECTs discard
      // rows via a no-op callback so they neither buffer in memory nor truncate/kill the connection early.
      const result = await this.executeOnConnection<T>(
        conn,
        stmtSql,
        [],
        database,
        isLast ? onRowBatch : discardBatch,
        isLast ? onFields : undefined,
        isLast ? opts : undefined,
        queryRecord,
        onDestroyConnection,
        { ...execOpts, skipUse: true, skipSessionZone: !isLast }
      );
      if (result.affectedRows !== undefined) {
        totalAffectedRows = (totalAffectedRows ?? 0) + result.affectedRows;
      }
      lastResult = result;
    }

    if (queryRecord?.cancelled) {
      if (onDestroyConnection) onDestroyConnection();
      throw createCancelError();
    }

    if (!lastResult) {
      throw new Error('No statements executed.');
    }

    return {
      ...lastResult,
      affectedRows: totalAffectedRows,
      executionTimeMs: Date.now() - scriptStart,
      sql: originalSql
    };
  }

  private async executeOnConnection<T = Record<string, unknown>>(
    conn: PoolConnection,
    cleanedSql: string,
    params: unknown[] = [],
    database?: string,
    onRowBatch?: (rows: T[], set?: number) => void,
    onFields?: (fields: FieldInfo[]) => void,
    opts?: QueryExecOptions,
    queryRecord?: ActiveQuery,
    onDestroyConnection?: () => void,
    execOpts?: ConnectionUse
  ): Promise<QueryResult<T>> {
    const start = Date.now();
    const threadId = conn.threadId;
    if (threadId) {
      this.activeThreadIds.add(threadId);
    }
    try {
      if (database && !execOpts?.skipUse) await conn.query(`USE ${this.quoteIdentifier(database)}`);

      let rows: T[] = [];
      let fields: FieldPacket[] | undefined;
      let affectedRows: number | undefined;
      let insertId: number | string | undefined;
      let rowCount = 0;
      /** The result sets after the first (a `CALL` of a procedure with several SELECTs). */
      const laterSets: Array<{ fields: FieldPacket[]; rows: T[]; rowCount: number }> = [];
      let truncated = false;
      const maxRows = opts?.maxRows;

      // Use raw streaming to avoid blocking the event loop when parsing/receiving large results
      await new Promise<void>((resolve, reject) => {
        // At runtime `PoolConnection.connection` is the core (callback) connection; mysql2's typings
        // declare the promise wrapper there, so it is read without the declared type.
        const rawConn: CallbackConnection | undefined = Reflect.get(conn as object, 'connection');
        if (!rawConn || typeof rawConn.query !== 'function') {
          // Fallback if raw connection is not accessible
          conn
            .query({ sql: cleanedSql, values: params, ...userQueryOptions(this.latLongSrids) })
            .then(([r, f]) => {
              if (queryRecord?.cancelled) {
                if (onDestroyConnection) onDestroyConnection();
                const cancelErr: CodedError = new Error('Query execution was interrupted');
                cancelErr.code = 'ECANCEL';
                reject(cancelErr);
                return;
              }
              const isMultiRs = Array.isArray(r) && r.length > 0 && Array.isArray(r[0]);
              if (isMultiRs) {
                const sets = (r as unknown[]).filter(Array.isArray);
                rows = (sets[sets.length - 1] ?? []) as T[];
                const perSet: Array<FieldPacket | FieldPacket[]> = f;
                const lastSet = perSet[sets.length - 1] ?? perSet[perSet.length - 1];
                fields = Array.isArray(lastSet) ? lastSet : f;
              } else {
                rows = Array.isArray(r) ? (r as T[]) : [];
                fields = f;
              }
              const okPacket = r as Partial<ResultSetHeader>;
              affectedRows = okPacket.affectedRows;
              insertId = okPacket.insertId;

              const bitCols = (fields || []).filter(col => col.type === 16).map(col => col.name);
              if (bitCols.length > 0) {
                for (const row of rows) {
                  if (row && typeof row === 'object') {
                    const record = row as Record<string, unknown>;
                    for (const col of bitCols) {
                      if (col in record) {
                        record[col] = convertBitBuffer(record[col]);
                      }
                    }
                  }
                }
              }

              if (typeof maxRows === 'number' && maxRows >= 0) {
                if (rows.length > maxRows) {
                  rows = rows.slice(0, maxRows);
                  truncated = true;
                }
              }
              rowCount = rows.length;

              if (onRowBatch && rows.length > 0) {
                onRowBatch(rows);
              }

              resolve();
            })
            .catch((err: unknown) => {
              if (queryRecord?.cancelled) {
                if (onDestroyConnection) onDestroyConnection();
                const cancelErr: CodedError = new Error('Query execution was interrupted');
                cancelErr.code = 'ECANCEL';
                cancelErr.cause = err;
                reject(cancelErr);
                return;
              }
              reject(enrichMysqlError(err, this.isMariaDB));
            });
          return;
        }

        const socket: Socket | undefined = Reflect.get(rawConn, 'stream');
        const statement = {
          sql: cleanedSql,
          values: params,
          ...userQueryOptions(this.latLongSrids),
          rowsAsArray: true
        };
        const query = execOpts?.isFileText
          ? queryFileStatement(rawConn, statement)
          : rawConn.query(statement);

        let isMaxRowsTruncated = false;
        let hasSkippedRows = false;
        let isSettled = false;

        // A socket that fails while the statement is still being sent (a statement bigger than the server's
        // max_allowed_packet makes the server close it) emits on the connection only: neither the query nor its
        // stream ever settles, and the caller waits forever. Settle on the connection's own error and close.
        const onConnectionError = (err: unknown) => handleError(err);
        const onConnectionClose = () =>
          handleError(
            Object.assign(new Error('Connection lost: the server closed the connection.'), {
              code: 'PROTOCOL_CONNECTION_LOST',
              fatal: true
            })
          );
        const detachConnectionListeners = () => {
          rawConn.removeListener?.('error', onConnectionError);
          socket?.removeListener('close', onConnectionClose);
        };

        const settleReject = (err: unknown) => {
          if (isSettled) return;
          isSettled = true;
          detachConnectionListeners();
          reject(err);
        };

        const settleResolve = () => {
          if (isSettled) return;
          isSettled = true;
          detachConnectionListeners();
          resolve();
        };

        const { promise: hasEnded, resolve: resolveEnded } = Promise.withResolvers<void>();
        let hasEndedByItself = false;
        const end = () => {
          hasEndedByItself = true;
          resolveEnded();
        };

        const handleError = (err: unknown) => {
          if (isMaxRowsTruncated) {
            // Treat the resulting interruption as truncation, not an error
            end();
            return;
          }
          if (queryRecord?.cancelled) {
            if (onDestroyConnection) onDestroyConnection();
            const cancelErr: CodedError = new Error(
              (err as { message?: string } | undefined)?.message ||
                'Query execution was interrupted'
            );
            cancelErr.code = 'ECANCEL';
            cancelErr.cause = err;
            settleReject(cancelErr);
            return;
          }
          settleReject(enrichMysqlError(err, this.isMariaDB));
        };

        query.on('error', handleError);
        rawConn.on?.('error', onConnectionError);
        // On the socket: the driver tells nobody when a connection that is closed with its tab takes a statement along.
        socket?.on('close', onConnectionClose);

        // A multi-result-set query (`CALL` a procedure with several SELECTs) emits one 'fields' event per result set,
        // then one with an empty list for the trailing OK packet, which is not a set. 'fields' and 'result' fire as the
        // driver parses, while the stream still holds rows of the set before (up to its buffer), so each row is tagged
        // with its set when parsed and read by that tag (1.6.0 UAT R2-1: 16 rows of the first set showed in the second).
        let parsedSets = 0;
        const setOfRow = new WeakMap<object, number>();
        /** The column names of each result set, and which of its columns are BIT, by set index. */
        const columnsBySet: { names: string[]; bits: number[] }[] = [];

        query.on('fields', (f: FieldPacket[]) => {
          if (!f || f.length === 0) return;
          columnsBySet.push({
            names: dedupeColumnNames(f.map(col => col.name)),
            bits: f.flatMap((col, index) => (col.type === 16 ? [index] : []))
          });
          if (parsedSets === 0) {
            fields = f;
            if (onFields) onFields(this.mapFields(f, database));
          } else {
            laterSets.push({ fields: f, rows: [], rowCount: 0 });
          }
          parsedSets++;
        });
        // Registered before `stream()`, whose own listener may hand the row out at once.
        query.on('result', (row: unknown) => {
          if (row && typeof row === 'object') setOfRow.set(row, Math.max(0, parsedSets - 1));
        });

        let currentBatch: T[] = [];
        let batchSet = 0;
        const flushBatch = () => {
          if (onRowBatch && currentBatch.length > 0) onRowBatch(currentBatch, batchSet);
          currentBatch = [];
        };

        const stream = query.stream({ objectMode: true });

        let firstSetRowCount = 0;
        let streamedRows = 0;

        stream.on('data', (streamed: ResultSetHeader | unknown[]) => {
          if (isMaxRowsTruncated) {
            return;
          }
          if (queryRecord?.cancelled) {
            if (execOpts?.isKept) {
              hasSkippedRows = true;
              return;
            }
            if (onDestroyConnection) onDestroyConnection();
            stream.pause();
            stream.destroy();
            const cancelErr: CodedError = new Error('Query execution was interrupted');
            cancelErr.code = 'ECANCEL';
            settleReject(cancelErr);
            return;
          }

          if (!Array.isArray(streamed)) {
            affectedRows = streamed.affectedRows;
            insertId = streamed.insertId;
          } else {
            const set = setOfRow.get(streamed) ?? 0;
            const { names, bits } = columnsBySet[set];
            for (const index of bits) streamed[index] = convertBitBuffer(streamed[index]);
            const row = rowFromValues(names, streamed);

            const isFirstResultSet = set === 0;
            if (typeof maxRows === 'number' && maxRows >= 0 && isFirstResultSet) {
              if (firstSetRowCount >= maxRows) {
                // Hold maxRows + 1 rows: stop reading at the driver
                truncated = true;
                isMaxRowsTruncated = true;
                if (onDestroyConnection) onDestroyConnection();

                flushBatch();

                if (execOpts?.isKept) {
                  // Without the KILL the rest would be read to its end, however long it is.
                  const killed = this.killThread(threadId ?? 0).catch(() => {
                    // Only a statement that still runs has to be cut off: this ends the transaction of the tab.
                    if (hasEndedByItself) return;
                    conn.destroy();
                    end();
                  });
                  void Promise.all([killed, hasEnded]).then(settleResolve);
                  return;
                }
                stream.pause();
                stream.destroy();

                // A failed KILL (no privilege, thread already gone) must not become an unhandled rejection.
                const killPromise = threadId
                  ? bestEffort(
                      this.killThread(threadId),
                      'kill query thread of a stopped stream',
                      log
                    )
                  : Promise.resolve();
                killPromise.finally(() => {
                  settleResolve();
                });
                return;
              }
              firstSetRowCount++;
            }

            const laterSet = laterSets[set - 1];
            if (onRowBatch) {
              if (set !== batchSet) {
                flushBatch();
                batchSet = set;
              }
              currentBatch.push(row as T);
              if (currentBatch.length >= 100) flushBatch();
            } else {
              (laterSet ? laterSet.rows : rows).push(row as T);
            }
            if (laterSet) laterSet.rowCount++;
            else rowCount++;
            streamedRows++;
            // Yield to event loop every 100 rows to keep UI responsive
            if (streamedRows % 100 === 0) {
              stream.pause();
              setImmediate(() => {
                if ((!isMaxRowsTruncated || execOpts?.isKept) && !isSettled) {
                  stream.resume();
                }
              });
            }
          }
        });

        stream.on('end', () => {
          if (isMaxRowsTruncated) {
            end();
            return;
          }
          // A cancel whose KILL failed is taken back, but the rows that came meanwhile are missing.
          if (queryRecord?.cancelled || hasSkippedRows) {
            if (onDestroyConnection) onDestroyConnection();
            const cancelErr: CodedError = new Error('Query execution was interrupted');
            cancelErr.code = 'ECANCEL';
            settleReject(cancelErr);
            return;
          }
          flushBatch();
          settleResolve();
        });

        stream.on('error', handleError);
      });

      const sessionZone = await this.sessionZoneForResult(
        conn,
        [...(fields ?? []), ...laterSets.flatMap(set => set.fields)],
        cleanedSql,
        truncated || !!execOpts?.skipSessionZone
      );

      return {
        rows: onRowBatch ? [] : rows,
        fields: this.mapFields(fields || [], database, sessionZone),
        affectedRows,
        rowCount,
        insertId,
        executionTimeMs: Date.now() - start,
        sql: cleanedSql,
        ...(truncated ? { truncated: true } : {}),
        ...(laterSets.length > 0 && {
          additionalResults: laterSets.map(set => ({
            rows: onRowBatch ? [] : set.rows,
            fields: this.mapFields(set.fields, database, sessionZone),
            rowCount: set.rowCount,
            executionTimeMs: Date.now() - start,
            sql: cleanedSql
          }))
        })
      };
    } finally {
      if (threadId) {
        this.activeThreadIds.delete(threadId);
      }
    }
  }

  /**
   * The session time zone to report with a result that has TIMESTAMP columns (the server renders them
   * in it). Read once per connection and kept until a statement that can change it runs. Never blocks
   * or fails the query: a truncated result's connection is being killed, and any read error just means
   * the grid shows the TIMESTAMP as stored.
   */
  private async sessionZoneForResult(
    conn: PoolConnection,
    fields: FieldPacket[] | undefined,
    sql: string,
    truncated: boolean
  ): Promise<string | undefined> {
    const key = ((conn as unknown as { connection?: object }).connection ?? conn) as object;
    const changed = CHANGES_SESSION_TIME_ZONE.test(sql);
    if (changed) this.sessionZones.delete(key);
    if (
      !(fields ?? []).some(
        f => this.resolveTypeName((f as { type?: number }).type ?? 0) === 'TIMESTAMP'
      )
    ) {
      return undefined;
    }
    const cached = this.sessionZones.get(key);
    if (cached) return cached;
    if (truncated) return undefined;
    try {
      const [rows] = await conn.query(
        'SELECT @@session.time_zone AS tz, @@system_time_zone AS sys'
      );
      const row = (rows as Array<{ tz?: unknown; sys?: unknown }>)[0];
      const zone = resolveMysqlSessionZone(row?.tz, row?.sys);
      if (zone) this.sessionZones.set(key, zone);
      return zone;
    } catch {
      return undefined;
    }
  }

  /**
   * Execute a single DDL statement that may contain semicolons in its body
   * (e.g., CREATE TRIGGER / CREATE EVENT with a BEGIN...END compound body).
   * Opens a short-lived dedicated connection with `multipleStatements: true`
   * so that mysql2 does not split the body on the first `;`.
   * This connection is never reused — it is created and immediately destroyed
   * after the query completes, so it does not weaken the pool's security posture.
   */
  /**
   * The session's current read-only flag. MariaDB before 11.1 and MySQL before 5.7.20 call the
   * variable `tx_read_only`; asking for the new name there is error 1193.
   */
  private async readSessionReadOnly(conn: PoolConnection): Promise<boolean> {
    const read = async (name: string): Promise<boolean> => {
      const [rows] = await conn.query(`SELECT @@session.${name} AS ro`);
      return Number((rows as Array<{ ro: number }>)[0]?.ro) === 1;
    };
    try {
      return await read('transaction_read_only');
    } catch (err) {
      const e = err as { errno?: number; code?: string };
      if (e?.errno === 1193 || e?.code === 'ER_UNKNOWN_SYSTEM_VARIABLE') {
        return read('tx_read_only');
      }
      throw err;
    }
  }

  async queryCompound(sql: string, database?: string): Promise<void> {
    const conn = await this.openOwnConnection(database, true);
    try {
      await conn.query(commentOutMySQLCliCommands(sql));
    } finally {
      await conn.end();
    }
  }

  /**
   * Runs each of `statements` alone, in order, on one connection that is closed afterwards, and returns the rows of the last.
   * The server refuses an entry that holds a second statement, before it runs any of it.
   */
  async runOnOwnConnection(
    statements: readonly string[],
    database?: string
  ): Promise<Record<string, unknown>[]> {
    const conn = await this.openOwnConnection(database, false);
    try {
      let rows: unknown;
      for (const statement of statements) [rows] = await conn.query(statement);
      return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
    } finally {
      await conn.end();
    }
  }

  private openOwnConnection(
    database: string | undefined,
    multipleStatements: boolean
  ): Promise<mysql.Connection> {
    if (!this.config) throw new Error('Database not connected');
    return mysql.createConnection({
      ...mysqlLogin(this.config, this.password),
      database: database ?? this.config.database ?? undefined,
      connectTimeout: connectTimeoutMs(this.config),
      multipleStatements,
      supportBigNumbers: true,
      bigNumberStrings: false
    });
  }

  // ── Transactions ──────────────────────────

  async beginTransaction(database?: string): Promise<void> {
    this.ensurePool();
    const conn = await this.pool!.getConnection();
    try {
      if (database) await conn.query(`USE \`${database.replace(/`/g, '``')}\``);
      await conn.beginTransaction();
    } catch (err) {
      conn.release();
      throw err;
    }
    this.activeTransaction = conn;
  }

  async commit(): Promise<void> {
    if (!this.activeTransaction) throw new Error('No active transaction');
    await this.activeTransaction.commit();
    this.activeTransaction.release();
    this.activeTransaction = null;
  }

  async rollback(): Promise<void> {
    if (!this.activeTransaction) throw new Error('No active transaction');
    await this.activeTransaction.rollback();
    this.activeTransaction.release();
    this.activeTransaction = null;
  }

  // ── Read Snapshots (consistent export reads) ───────────────

  async beginReadSnapshot(
    database: string,
    options: ReadSnapshotOptions = {}
  ): Promise<{
    snapshotId: string;
    warnings: string[];
    nonSnapshotTables: { name: string; engine: string }[];
  }> {
    this.ensurePool();
    const conn = await this.pool!.getConnection();
    // Registered BEFORE the setup queries run: a disconnect() that arrives while they are awaited must find this
    // session and end it, or pool.end() would wait forever for a connection nobody is going to release.
    const snapshotId = crypto.randomUUID();
    const timer = setTimeout(() => {
      void bestEffort(this.endReadSnapshot(snapshotId), 'end expired read snapshot', log);
    }, SNAPSHOT_TIMEOUT_MS);
    timer.unref();
    this.snapshotSessions.set(snapshotId, { conn, timer });
    try {
      if (database) await conn.query(`USE ${this.quoteIdentifier(database)}`);
      // ANSI_QUOTES makes SHOW CREATE print "name" instead of `name`, which another server (or a dump loaded
      // without that mode) reads as a string literal. Definitions read through a snapshot are meant to be replayed.
      await conn.query(MYSQL_SNAPSHOT_SQL_MODE);
      if (options.lockWaitTimeoutSec !== undefined) {
        // The snapshot's first read of a table queues behind an ALTER TABLE that waits for someone else's transaction:
        // without a limit the run waits as long as that transaction lives.
        const seconds = Math.max(1, Math.floor(Number(options.lockWaitTimeoutSec)) || 1);
        await conn.query(`SET SESSION lock_wait_timeout = ${seconds}`);
      }
      await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      await conn.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');

      const [tableRows] = await conn.query(
        "SELECT TABLE_NAME, ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE' AND (ENGINE IS NULL OR UPPER(ENGINE) != 'INNODB')",
        [database]
      );

      // The handler builds the user-facing text from `nonSnapshotTables` (it knows which tables are exported);
      // `warnings` stays for adapter-level notes and is empty today.
      const warnings: string[] = [];
      const nonSnapshotTables: { name: string; engine: string }[] = [];
      if (Array.isArray(tableRows)) {
        for (const row of tableRows as { TABLE_NAME: string; ENGINE: string | null }[]) {
          const engine = row.ENGINE ?? 'UNKNOWN';
          nonSnapshotTables.push({ name: row.TABLE_NAME, engine });
        }
      }
      return { snapshotId, warnings, nonSnapshotTables };
    } catch (err) {
      await bestEffort(this.endReadSnapshot(snapshotId), 'end read snapshot', log);
      throw enrichMysqlError(err, this.isMariaDB);
    }
  }

  async querySnapshot<T = Record<string, unknown>>(
    snapshotId: string,
    sql: string,
    params?: unknown[]
  ): Promise<QueryResult<T>> {
    const session = this.snapshotSessions.get(snapshotId);
    if (!session) {
      throw new Error(`Snapshot session "${snapshotId}" not found or has expired.`);
    }
    const cleanedSql = commentOutMySQLCliCommands(sql);
    return this.executeOnConnection<T>(session.conn, cleanedSql, params);
  }

  async endReadSnapshot(snapshotId: string): Promise<void> {
    const session = this.snapshotSessions.get(snapshotId);
    if (!session) return;
    this.snapshotSessions.delete(snapshotId);
    clearTimeout(session.timer);
    try {
      await session.conn.rollback();
    } catch {
      // Ignore rollback errors during release
    } finally {
      session.conn.release();
    }
  }

  // ── Write sessions (a database mirror writes on one private connection) ──

  /**
   * Reserves a pooled connection that nothing else can reach. The adapter-wide `activeTransaction` is not used: it
   * would drag a user's own queries on the same connection into a half-applied chunk, the same reason snapshots
   * have their own session. Transactions on it are plain SQL (`START TRANSACTION` / `COMMIT`).
   */
  async beginWriteSession(
    database: string,
    options: WriteSessionOptions = {}
  ): Promise<{ sessionId: string }> {
    this.ensurePool();
    const conn = await this.pool!.getConnection();
    // Registered before the setup queries, for the same reason as a snapshot: a disconnect() that arrives while
    // they are awaited must find the session and end it, or pool.end() waits for a connection nobody releases.
    const sessionId = crypto.randomUUID();
    const timer = setTimeout(() => {
      void bestEffort(this.endWriteSession(sessionId), 'end expired write session', log);
    }, SNAPSHOT_TIMEOUT_MS);
    timer.unref();
    this.writeSessions.set(sessionId, { conn, timer });
    try {
      await conn.query('SET NAMES utf8mb4');
      if (database) await conn.query(`USE ${this.quoteIdentifier(database)}`);
      // A fixed allow-list: the values are bound, and no caller can name another variable.
      if (options.sqlMode !== undefined) {
        await conn.query('SET SESSION sql_mode = ?', [options.sqlMode]);
      }
      if (options.timeZone !== undefined) {
        await conn.query('SET SESSION time_zone = ?', [options.timeZone]);
      }
      if (options.foreignKeyChecks !== undefined) {
        await conn.query(`SET SESSION foreign_key_checks = ${options.foreignKeyChecks ? 1 : 0}`);
      }
      if (options.uniqueChecks !== undefined) {
        await conn.query(`SET SESSION unique_checks = ${options.uniqueChecks ? 1 : 0}`);
      }
      if (options.lockWaitTimeoutSec !== undefined) {
        const seconds = Math.max(1, Math.floor(Number(options.lockWaitTimeoutSec)) || 1);
        await conn.query(`SET SESSION lock_wait_timeout = ${seconds}`);
        await conn.query(`SET SESSION innodb_lock_wait_timeout = ${seconds}`);
      }
      return { sessionId };
    } catch (err) {
      await bestEffort(this.endWriteSession(sessionId), 'end write session', log);
      throw enrichMysqlError(err, this.isMariaDB);
    }
  }

  /** Runs `sql` as given (no CLI-command rewriting: it is program-built DDL whose body may hold any text). */
  async queryWriteSession<T = Record<string, unknown>>(
    sessionId: string,
    sql: string,
    params?: unknown[]
  ): Promise<QueryResult<T>> {
    const session = this.writeSessions.get(sessionId);
    if (!session) {
      throw new Error(`Write session "${sessionId}" not found or has expired.`);
    }
    try {
      return await this.executeOnConnection<T>(session.conn, sql, params);
    } catch (err) {
      const table = fullTableOf(err);
      if (table === null) throw err;
      const engine = await bestEffort(
        session.conn
          .query(
            'SELECT ENGINE AS engine FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
            [table]
          )
          .then(([rows]) => (rows as { engine?: string }[])[0]?.engine),
        'read the engine of a full table',
        log
      );
      throw isServerFull(engine ?? undefined) ? Object.assign(err as Error, { fatal: true }) : err;
    }
  }

  /**
   * Stops the statement a snapshot or write session is running (`KILL QUERY` from another connection), so a statement
   * blocked on a lock ends at once. The session itself stays usable.
   */
  async cancelSessionQuery(sessionId: string): Promise<void> {
    const session = this.snapshotSessions.get(sessionId) ?? this.writeSessions.get(sessionId);
    const threadId = session?.conn.threadId;
    if (!threadId) return;
    await bestEffort(this.killThread(threadId), 'cancel session query', log);
  }

  /** The connection is closed, not given back: its settings (no foreign keys, another SQL mode) must not reach the grid. */
  async endWriteSession(sessionId: string): Promise<void> {
    const session = this.writeSessions.get(sessionId);
    if (!session) return;
    this.writeSessions.delete(sessionId);
    clearTimeout(session.timer);
    try {
      // Anything still open is the abandoned half of a chunk.
      await session.conn.rollback();
    } catch {
      // Ignore rollback errors during release
    } finally {
      session.conn.destroy();
    }
  }

  // ── Dialect helpers ────────────────────────

  quoteIdentifier(name: string): string {
    return `\`${name.replace(/`/g, '``')}\``;
  }

  getTypeKeywords(): string[] {
    return [
      'INT',
      'BIGINT',
      'SMALLINT',
      'TINYINT',
      'MEDIUMINT',
      'VARCHAR',
      'TEXT',
      'TINYTEXT',
      'MEDIUMTEXT',
      'LONGTEXT',
      'CHAR',
      'BLOB',
      'MEDIUMBLOB',
      'LONGBLOB',
      'FLOAT',
      'DOUBLE',
      'DECIMAL',
      'NUMERIC',
      'DATE',
      'DATETIME',
      'TIMESTAMP',
      'TIME',
      'YEAR',
      'BOOLEAN',
      'BOOL',
      'JSON',
      'ENUM',
      'SET',
      'BINARY',
      'VARBINARY'
    ];
  }

  // ── Private helpers ────────────────────────

  ensurePool(): void {
    if (!this.pool) throw new Error('MySQL adapter not connected. Call connect() first.');
  }

  mapFields(fields: FieldPacket[], databaseContext?: string, sessionZone?: string): FieldInfo[] {
    const names = dedupeColumnNames((fields || []).map(f => f.name));
    return (fields || []).map((f, index) => {
      const fp = f as FieldPacket & {
        orgName?: string;
        orgTable?: string;
        db?: string;
        flags?: number;
      };
      const flags = fp.flags ?? 0;
      const orgName = fp.orgName ?? '';
      const orgTable = fp.orgTable ?? '';
      const database = fp.db || databaseContext || this.config?.database || '';
      let type = this.resolveTypeName(f.type ?? 0);
      if ((flags & FLAG_ENUM) !== 0) {
        type = 'ENUM';
      } else if ((flags & FLAG_SET) !== 0) {
        type = 'SET';
      }
      const isExpression = orgName === '' || orgTable === '';
      const temporal = mysqlTemporalKind(type);

      return {
        name: names[index],
        type,
        nullable: (flags & FLAG_NOT_NULL) === 0,
        length: f.length,
        orgName,
        orgTable,
        database,
        isPrimaryKey: (flags & FLAG_PRI_KEY) !== 0,
        isAutoIncrement: (flags & FLAG_AUTO_INCREMENT) !== 0,
        isExpression,
        // isEditable is resolved later by buildEditabilityContext()
        isEditable: false,
        ...(temporal ? { temporal } : {}),
        ...(temporal === 'instant' && sessionZone ? { sessionZone } : {})
      } satisfies FieldInfo;
    });
  }

  resolveTypeName(typeCode: number): string {
    // mysql2 `Types` enum — full map so result columns from expressions / functions
    // / EXPLAIN don't fall through to "UNKNOWN".
    const typeMap: Record<number, string> = {
      0: 'DECIMAL',
      1: 'TINYINT',
      2: 'SMALLINT',
      3: 'INT',
      4: 'FLOAT',
      5: 'DOUBLE',
      6: 'NULL',
      7: 'TIMESTAMP',
      8: 'BIGINT',
      9: 'MEDIUMINT',
      10: 'DATE',
      11: 'TIME',
      12: 'DATETIME',
      13: 'YEAR',
      14: 'DATE',
      15: 'VARCHAR',
      16: 'BIT',
      245: 'JSON',
      246: 'DECIMAL',
      247: 'ENUM',
      248: 'SET',
      249: 'TINYBLOB',
      250: 'MEDIUMBLOB',
      251: 'LONGBLOB',
      252: 'BLOB',
      253: 'VARCHAR',
      254: 'CHAR',
      255: 'GEOMETRY'
    };
    return typeMap[typeCode] ?? 'UNKNOWN';
  }
}
