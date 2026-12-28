// ──────────────────────────────────────────────
// MSSQLAdapterCore — connection lifecycle, pools, sessions, and query execution.
// ──────────────────────────────────────────────

import type { ConnectionConfiguration as TediousConnectionConfig } from 'tedious';
import { Connection, Request } from 'tedious';
import { Pool } from 'tarn';
import type { ConnectionConfig, DialectId, DbServerStats } from '@shared/types/connection.types';
import type { QueryResult, FieldInfo } from '@shared/types/query.types';
import type { QueryExecOptions } from '@host/worker/dialect';
import { buildTediousConfig } from './mssqlConfig';
import { MssqlEntraAuthProvider } from './mssqlEntraAuth';
import {
  inferTediousType,
  mapDeclaredTypeToTedious,
  parseDeclaredTypeOptions,
  tediousRuntimeTypeToDisplayName,
  checkMssqlLossyType,
  mssqlTemporalKind
} from './mssqlTypes';
import { spatialToText } from './mssqlSpatial';
import { hierarchyIdToText } from './mssqlHierarchyId';
import { enrichMssqlError, explainLoginFailure, type MssqlErrorToken } from './mssqlErrors';
import { exactTemporalValue, plainLargeNumber } from './mssqlValues';
import { isEligibleForDescribeFirstResultSet } from './MSSQLAdapter.dml';
import { resolvePhysicalDatabase } from './MSSQLAdapter.schema';
import { bestEffort, bestEffortSync, sleep } from '@shared/utils/async';
import { log as rootLog } from '@host/worker/log';
import { errorMessage } from '@shared/utils/errors';
import { dedupeColumnNames } from '@shared/utils/resultColumns';

const log = rootLog.child('mssql');

/**
 * Lock-wait cap for pooled background / read-only queries so a read against a locked table on a
 * default (READ_COMMITTED_SNAPSHOT OFF) database fails fast with Msg 1222 instead of hanging.
 */
export const BACKGROUND_LOCK_TIMEOUT_MS = 3_000;

/** How long {@link MSSQLAdapterCore.vacateDatabase} waits for Darang's own running queries. */
const VACATE_TIMEOUT_MS = 5_000;
const VACATE_POLL_MS = 50;

export interface DescribeColumnInfo {
  column_ordinal: number;
  name: string;
  is_hidden: boolean | number;
  is_nullable: boolean | number;
  system_type_name: string | null;
  is_identity_column: boolean | number;
  is_part_of_unique_key: boolean | number;
  is_updateable: boolean | number;
  is_computed_column: boolean | number;
  source_database: string | null;
  source_schema: string | null;
  source_table: string | null;
  source_column: string | null;
}

export interface MssqlSession {
  sessionKey: string;
  database: string;
  conn: Connection;
  busy: boolean;
  lastUsedAt: number;
  tranIdleSince: number | null;
  currentRequest: Request | null;
}

interface ResultSetCollector {
  fields: FieldInfo[];
  rows: Record<string, unknown>[];
  rowCount?: number;
  affectedRows?: number;
}

/** One column of a tedious `row` event (rows arrive as column arrays, see `useColumnNames: false`). */
interface MssqlRowColumn {
  value?: unknown;
}

/** The part of tedious's column metadata this adapter reads. */
interface MssqlColumnMeta {
  colName?: string;
  type?: { name?: string };
  udtInfo?: { typeName?: string };
  flags?: number;
  dataLength?: number;
  precision?: number;
  scale?: number;
}

/** A spatial value as WKT and a hierarchyid as its path, as `.ToString()` gives them (1.6.0 UAT R-3); other bytes stay hex. */
function udtText(bytes: Buffer, udtTypeName: string | undefined): string | undefined {
  switch (udtTypeName?.toLowerCase()) {
    case 'geography':
      return spatialToText(bytes, true);
    case 'geometry':
      return spatialToText(bytes, false);
    case 'hierarchyid':
      return hierarchyIdToText(bytes);
    default:
      return undefined;
  }
}

function isShowplanResultSet(res: QueryResult): boolean {
  if (!res?.rows || res.rows.length !== 1 || res.fields?.length !== 1) return false;
  const val = Object.values(res.rows[0] ?? {})[0];
  return typeof val === 'string' && val.trimStart().startsWith('<ShowPlanXML');
}

export class MSSQLAdapterCore {
  readonly dialect: DialectId = 'mssql';

  protected config: ConnectionConfig | null = null;
  protected password = '';
  protected defaultDatabase = 'master';
  public defaultSchema = 'dbo';
  protected serverVersion = '';
  protected isAzure = false;
  protected engineEdition = 0;
  protected productMajorVersion = 0;

  /** Metadata pools keyed by physical database name for catalog / internal queries. */
  protected metadataPools = new Map<string, Pool<Connection>>();

  /** Pooled connections whose session state (e.g. LOCK_TIMEOUT) could not be reset; rejected by pool validation. */
  protected taintedPoolConns = new WeakSet<Connection>();

  /** Pinned 1:1 sessions keyed by tabId for interactive user queries. */
  protected sessions = new Map<string, MssqlSession>();

  /** Interval timer for reaping abandoned sessions and idle transactions. */
  protected idleCleanupTimer: NodeJS.Timeout | null = null;

  /** A rename, collation change or drop under way; `done` resolves to the name the database has when it is over. */
  protected exclusiveChange: { database: string; done: Promise<string> } | undefined = undefined;

  /** Active requests across all connections, tracked for termination/cancellation. */
  protected activeRequests = new Set<{ conn: Connection; request: Request }>();

  /** Running queries keyed by queryId, tracked for per-query cancellation. */
  protected activeQueries = new Map<
    string,
    { conn: Connection; request: Request; cancelledByUser?: boolean }
  >();

  /** Dedicated connection for internal transactional batches (exporter, table saves). */
  protected internalTxConn: Connection | null = null;
  /** Physical database the internal transaction connection is bound to. */
  protected internalTxDatabase: string | null = null;
  /** A tedious Connection runs one request at a time: calls on the pinned transaction connection
   *  are chained so a concurrent read of the same database queues instead of corrupting it. */
  protected internalTxChain: Promise<unknown> = Promise.resolve();

  /** Last SQL executed on this adapter instance, used by buildEditabilityContext. */
  public lastQuerySql?: string;

  /** Token provider for Microsoft Entra interactive authentication. */
  protected entraAuthProvider: MssqlEntraAuthProvider | null = null;

  private async buildConnectionConfig(database?: string): Promise<TediousConnectionConfig> {
    if (!this.config) throw new Error('Database adapter is not connected.');
    let accessToken: string | undefined;
    if (this.config.mssqlOptions?.authType === 'entra-interactive') {
      if (!this.entraAuthProvider) {
        this.entraAuthProvider = new MssqlEntraAuthProvider(this.config);
      }
      accessToken = await this.entraAuthProvider.getAccessToken();
    }
    return buildTediousConfig(this.config, this.password, database, accessToken);
  }

  async connect(config: ConnectionConfig, password: string): Promise<void> {
    this.config = config;
    this.password = password;
    this.defaultDatabase = config.database || 'master';

    if (config.mssqlOptions?.authType === 'entra-interactive') {
      this.entraAuthProvider = new MssqlEntraAuthProvider(config);
    }

    try {
      // Verify connection and read server edition / version
      const testCfg = await this.buildConnectionConfig(this.defaultDatabase);
      const testConn = new Connection(testCfg);

      const loginMessages: MssqlErrorToken[] = [];
      testConn.on('errorMessage', (m: MssqlErrorToken) => loginMessages.push(m));
      await new Promise<void>((resolve, reject) => {
        testConn.connect(err => {
          if (err) reject(explainLoginFailure(err, loginMessages));
          else resolve();
        });
        testConn.on('error', () => {
          // Prevent unhandled error event on the test connection
        });
      });

      try {
        // Query version & edition properties
        const req = new Request(
          `SELECT
             CAST(SERVERPROPERTY('ProductVersion') AS NVARCHAR(128)) AS ProductVersion,
             CAST(SERVERPROPERTY('ProductLevel') AS NVARCHAR(128)) AS ProductLevel,
             CAST(SERVERPROPERTY('Edition') AS NVARCHAR(128)) AS Edition,
             CAST(SERVERPROPERTY('ProductMajorVersion') AS INT) AS ProductMajorVersion,
             CAST(SERVERPROPERTY('EngineEdition') AS INT) AS EngineEdition,
             SCHEMA_NAME() AS DefaultSchema`,
          () => {}
        );

        let pVer = '';
        let pLvl = '';
        let edit = '';
        let pMajor = 0;
        let engEdition = 0;
        let defSchema = 'dbo';

        await new Promise<void>((resolve, reject) => {
          req.on('row', (columns: MssqlRowColumn[]) => {
            pVer = String(columns[0]?.value ?? '');
            pLvl = String(columns[1]?.value ?? '');
            edit = String(columns[2]?.value ?? '');
            pMajor = Number(columns[3]?.value ?? 0);
            engEdition = Number(columns[4]?.value ?? 0);
            if (columns[5]?.value) {
              defSchema = String(columns[5].value);
            }
          });
          req.on('requestCompleted', resolve);
          req.on('error', reject);
          testConn.execSqlBatch(req);
        });

        this.isAzure = this.config?.mssqlOptions?.isAzure ?? engEdition === 5;
        this.engineEdition = engEdition;
        this.productMajorVersion = pMajor;
        this.serverVersion = `${pVer} ${pLvl} (${edit})`.trim();
        this.defaultSchema = defSchema;
      } finally {
        testConn.close();
      }

      // Start background session idle-reaper timer (runs every 60s)
      this.startIdleCleanupTimer();
    } catch (err) {
      await bestEffort(this.disconnect(), 'disconnect after failed connect', log);
      throw err;
    }
  }

  async disconnect(): Promise<void> {
    if (this.idleCleanupTimer) {
      clearInterval(this.idleCleanupTimer);
      this.idleCleanupTimer = null;
    }

    if (this.entraAuthProvider) {
      this.entraAuthProvider.dispose();
      this.entraAuthProvider = null;
    }

    // Terminate any active requests
    await bestEffort(this.terminate(), 'cancel active requests', log);
    this.activeQueries.clear();

    // Close all pinned sessions
    const closeSessionPromises = Array.from(this.sessions.values()).map(async session => {
      bestEffortSync(() => session.conn.close(), 'close pinned session connection', log);
    });
    this.sessions.clear();
    await Promise.all(closeSessionPromises);

    // Destroy all metadata pools
    const destroyPoolPromises = Array.from(this.metadataPools.values()).map(pool => pool.destroy());
    this.metadataPools.clear();
    await Promise.all(destroyPoolPromises);

    // Close internal transaction connection if open
    if (this.internalTxConn) {
      const txConn = this.internalTxConn;
      bestEffortSync(() => txConn.close(), 'close internal transaction connection', log);
      this.internalTxConn = null;
      this.internalTxDatabase = null;
    }

    this.config = null;
    this.password = '';
  }

  /** Destroys and forgets the cached metadata pool for one database, if any is open. Called
   *  before dropping or renaming a database — an idle pooled connection Darang itself opened
   *  while browsing is exactly the kind of "database is currently in use" SQL Server rejects a
   *  DROP DATABASE for (Msg 3702). Safe to call on a database with no cached pool (no-op). */
  async evictMetadataPool(database: string): Promise<void> {
    const pool = this.metadataPools.get(database);
    if (!pool) return;
    this.metadataPools.delete(database);
    await pool.destroy();
  }

  /**
   * Takes every connection of this adapter out of `database`, so that a statement that needs it exclusively (a rename
   * or a new collation, Msg 5030; a drop, Msg 3702) is not blocked by Darang itself. Query tabs move to `master` and
   * keep their temp tables (not on Azure, which has no USE: they get a new connection); their next query names its
   * database and moves them back. Throws when something is still running there, and leaves that alone.
   */
  async vacateDatabase(database: string): Promise<void> {
    const isTarget = (name: string | null) => name?.toLowerCase() === database.toLowerCase();
    const inUse = () =>
      new Error(
        `Cannot change "${database}": Darang is still running a query or a transaction in it. ` +
          'Finish or cancel it, then try again.'
      );
    const isTabInUse = (tab: MssqlSession) => tab.busy || tab.conn.inTransaction;

    const tabs = Array.from(this.sessions.values()).filter(s => isTarget(s.database));
    if (isTarget(this.internalTxDatabase) || tabs.some(isTabInUse)) throw inUse();
    for (const tab of tabs) {
      // Checked again: the tab may have been used while the one before it was moving.
      if (isTabInUse(tab)) throw inUse();
      await this.getOrCreateSession(tab.sessionKey, 'master');
    }

    const deadline = Date.now() + VACATE_TIMEOUT_MS;
    for (const [name, pool] of Array.from(this.metadataPools)) {
      if (!isTarget(name)) continue;
      // `destroy` would wait for a running query without a limit.
      while (pool.numUsed() + pool.numPendingAcquires() + pool.numPendingCreates() > 0) {
        if (Date.now() >= deadline) throw inUse();
        await sleep(VACATE_POLL_MS);
      }
      await this.evictMetadataPool(name);
    }
  }

  /**
   * Runs `change`, which needs `database` to itself and returns the name it has afterwards (a dropped one keeps its
   * name: the server then says that it is gone). Calls for that database wait until it is over, since a connection they
   * open would make the server refuse the change.
   */
  async withExclusiveDatabase(database: string, change: () => Promise<string>): Promise<void> {
    // The change itself runs from master, so it would wait for its own end.
    if (database.toLowerCase() === 'master') {
      throw new Error(`Cannot change "${database}": it is a system database.`);
    }
    while (this.exclusiveChange) await this.exclusiveChange.done;
    const { promise: done, resolve: finish } = Promise.withResolvers<string>();
    this.exclusiveChange = { database, done };
    let currentName = database;
    try {
      await this.vacateDatabase(database);
      currentName = await change();
    } finally {
      this.exclusiveChange = undefined;
      finish(currentName);
    }
  }

  /** The change that a call for `database` has to wait for: one that needs its database exclusively. */
  protected changeHolding(database?: string): MSSQLAdapterCore['exclusiveChange'] {
    const target = database ? resolvePhysicalDatabase(database) : this.defaultDatabase;
    const changing = this.exclusiveChange?.database;
    return target.toLowerCase() === changing?.toLowerCase() ? this.exclusiveChange : undefined;
  }

  /** Where a call for `database` goes once that change is over. Another one may have begun by then: check again. */
  protected async databaseAfterChange(database?: string): Promise<string | undefined> {
    const change = this.changeHolding(database);
    if (!change) return database;
    const target = database ? resolvePhysicalDatabase(database) : this.defaultDatabase;
    const currentName = await change.done;
    return database && currentName + database.slice(target.length);
  }

  /** The database was renamed: calls that name no database, and later connections, go to its new name. */
  followRename(oldName: string, newName: string): void {
    const isOld = (name?: string) => name?.toLowerCase() === oldName.toLowerCase();
    if (isOld(this.defaultDatabase)) this.defaultDatabase = newName;
    if (this.config && isOld(this.config.database)) {
      this.config = { ...this.config, database: newName };
    }
  }

  async ping(): Promise<boolean> {
    try {
      await this.query('SELECT 1;');
      return true;
    } catch {
      return false;
    }
  }

  async getVersion(): Promise<string> {
    return this.serverVersion;
  }

  async getServerStats(database?: string): Promise<DbServerStats> {
    const host = this.config?.host || 'localhost';
    const port = Number(this.config?.port || 1433);
    const fallbackStats: DbServerStats = {
      host,
      networkType: 'TDS (TCP/IP)',
      connected: 'Yes',
      realHostname: host,
      serverOs: 'Unknown',
      serverVersion: this.serverVersion || 'Unknown',
      port,
      compressedProtocol: 'No', // TDS protocol does not use MySQL-style network compression
      unicodeEnabled: 'Yes', // SQL Server natively supports Unicode with UCS-2/UTF-16
      sslEnabled:
        this.config?.sslConfig?.mode && this.config.sslConfig.mode !== 'disable' ? 'Yes' : 'No',
      clientVersion: 'tedious (pure JS TDS)',
      uptime: 'Unknown',
      uptimeSeconds: 0,
      threads: 0,
      questions: 0, // Placeholder: SQL Server does not have a global question counter
      slowQueries: 0, // Placeholder: slow query tracking requires Query Store or Extended Events
      opens: 0, // Placeholder: MySQL-specific table cache metric
      flushTables: 0, // Placeholder: MySQL-specific flush metric
      openTables: 0, // Placeholder: MySQL-specific table cache metric
      queriesPerSecondAvg: 0, // Placeholder: requires time-window sampling
      serverTime: 'Unknown',
      serverTimeMs: Date.now()
    };

    if (!this.config) {
      return fallbackStats;
    }

    const targetDb = database || this.defaultDatabase;

    // 1. Machine name / Real hostname
    let realHostname = host;
    await bestEffort(
      async () => {
        const res = await this.query<{ machine: string }>(
          `SELECT CAST(SERVERPROPERTY('MachineName') AS NVARCHAR(128)) AS machine;`,
          [],
          targetDb
        );
        if (res.rows[0]?.machine) realHostname = String(res.rows[0].machine);
      },
      'read machine name',
      log
    );

    // 2. Server OS
    let serverOs = 'Unknown';
    if (this.isAzure) {
      serverOs = 'Azure SQL Database';
    } else {
      await bestEffort(
        async () => {
          const res = await this.query<{ host_platform: string }>(
            `SELECT host_platform FROM sys.dm_os_host_info;`,
            [],
            targetDb
          );
          if (res.rows[0]?.host_platform) serverOs = String(res.rows[0].host_platform);
        },
        'read host platform',
        log
      );
    }

    // 3. Full server version from @@VERSION
    let serverVersion = this.serverVersion || 'Unknown';
    await bestEffort(
      async () => {
        const res = await this.query<{ ver: string }>(`SELECT @@VERSION AS ver;`, [], targetDb);
        if (res.rows[0]?.ver) serverVersion = String(res.rows[0].ver);
      },
      'read server version',
      log
    );

    // 4. TLS / SSL encrypt option
    let sslEnabled = fallbackStats.sslEnabled;
    await bestEffort(
      async () => {
        const res = await this.query<{ encrypt_option: string }>(
          `SELECT encrypt_option FROM sys.dm_exec_connections WHERE session_id = @@SPID;`,
          [],
          targetDb
        );
        const opt = String(res.rows[0]?.encrypt_option ?? '').toUpperCase();
        if (opt === 'TRUE' || opt === '1') {
          sslEnabled = 'Yes';
        } else if (opt === 'FALSE' || opt === '0') {
          sslEnabled = 'No';
        }
      },
      'read connection encryption',
      log
    );

    // 5. Uptime & Start Time (not available on Azure SQL Database)
    let uptime = 'Unknown';
    let uptimeSeconds = 0;
    if (!this.isAzure) {
      await bestEffort(
        async () => {
          // Computed server-side: sqlserver_start_time has no timezone info, so subtracting it
          // from the client's Date.now() would be off by the server's UTC offset (and negative,
          // hence clamped to 0, whenever the server's local clock reads ahead of true UTC).
          const res = await this.query<{ uptime_seconds: number }>(
            `SELECT DATEDIFF(SECOND, sqlserver_start_time, GETDATE()) AS uptime_seconds FROM sys.dm_os_sys_info;`,
            [],
            targetDb
          );
          const rawSeconds = res.rows[0]?.uptime_seconds;
          if (rawSeconds != null && !isNaN(Number(rawSeconds))) {
            uptimeSeconds = Math.max(0, Number(rawSeconds));
            const days = Math.floor(uptimeSeconds / 86400);
            const hours = Math.floor((uptimeSeconds % 86400) / 3600);
            const minutes = Math.floor((uptimeSeconds % 3600) / 60);
            const seconds = uptimeSeconds % 60;
            uptime = days > 0 ? `${days} days, ` : '';
            uptime += `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
          }
        },
        'read server uptime',
        log
      );
    }

    // 6. User sessions count (mapped to threads)
    let threads = 0;
    await bestEffort(
      async () => {
        const res = await this.query<{ total: number }>(
          `SELECT COUNT(*) AS total FROM sys.dm_exec_sessions WHERE is_user_process = 1;`,
          [],
          targetDb
        );
        if (res.rows[0]?.total != null) threads = Number(res.rows[0].total);
      },
      'read user session count',
      log
    );

    // 7. Server local time
    let serverTime = 'Unknown';
    let serverTimeMs = Date.now();
    await bestEffort(
      async () => {
        const res = await this.query<{ st: string | Date }>(
          `SELECT SYSDATETIME() AS st;`,
          [],
          targetDb
        );
        const stRaw = res.rows[0]?.st;
        if (stRaw) {
          const parsed = new Date(stRaw);
          if (!isNaN(parsed.getTime())) {
            serverTimeMs = parsed.getTime();
            serverTime = parsed.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
          }
        }
      },
      'read server time',
      log
    );

    return {
      ...fallbackStats,
      realHostname,
      serverOs,
      serverVersion,
      sslEnabled,
      uptime,
      uptimeSeconds,
      threads,
      serverTime,
      serverTimeMs
    };
  }

  async terminate(): Promise<void> {
    for (const { conn } of this.activeRequests) {
      bestEffortSync(() => conn.cancel(), 'cancel active request', log);
    }
  }

  /**
   * Cancel the one running query that was started with `opts.queryId === queryId`, and nothing
   * else on this connection. Resolves true when a running query was found and a cancel was issued,
   * false when the id is unknown or already finished.
   */
  async cancelQuery(queryId: string): Promise<boolean> {
    if (!queryId) return false;
    const active = this.activeQueries.get(queryId);
    if (!active) return false;
    try {
      // tedious only sends the attention when a request is in flight and returns false otherwise.
      if (!active.conn.cancel()) return false;
      active.cancelledByUser = true;
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Release and close a pinned tab session (rolling back any open transaction).
   */
  async releaseSession(sessionKey: string): Promise<void> {
    const session = this.sessions.get(sessionKey);
    if (!session) return;
    this.sessions.delete(sessionKey);

    await bestEffort(
      async () => {
        if (session.conn.inTransaction) {
          // Rollback open transaction
          await new Promise<void>(resolve => {
            const req = new Request('ROLLBACK TRAN;', () => resolve());
            req.on('error', () => resolve());
            req.on('requestCompleted', () => resolve());
            session.conn.execSqlBatch(req);
          });
        }
      },
      'roll back the released session',
      log
    );

    bestEffortSync(() => session.conn.close(), 'close released session connection', log);
  }

  /**
   * Commit or roll back an open transaction on a pinned tab session.
   */
  async resolveSessionTransaction(sessionKey: string, commit: boolean): Promise<void> {
    const session = this.sessions.get(sessionKey);
    if (!session) return;
    if (session.conn.inTransaction) {
      const sql = commit ? 'COMMIT TRAN;' : 'ROLLBACK TRAN;';
      await new Promise<void>((resolve, reject) => {
        let reqError: Error | null = null;
        const req = new Request(sql, err => {
          if (err) reqError = err;
        });
        req.on('requestCompleted', () => {
          if (reqError) reject(enrichMssqlError(reqError));
          else resolve();
        });
        req.on('error', err => {
          reqError = err;
        });
        session.conn.execSqlBatch(req);
      });
    }
  }

  async describeFirstResultSet(
    sql: string,
    database?: string
  ): Promise<DescribeColumnInfo[] | null> {
    // Never cached: the result describes the table as it is NOW. A cached answer outlives an ALTER TABLE
    // (a column added/renamed/retyped from the table editor or another tab) and then maps the grid's
    // columns onto the wrong source columns, or turns the whole grid read-only.
    const targetDb = database || this.defaultDatabase;

    const describeQuery = `
      SELECT
        column_ordinal,
        name,
        is_hidden,
        is_nullable,
        system_type_name,
        is_identity_column,
        is_part_of_unique_key,
        is_updateable,
        is_computed_column,
        source_database,
        source_schema,
        source_table,
        source_column
      FROM sys.dm_exec_describe_first_result_set(@__p1, NULL, 1)
      WHERE is_hidden = 0
      ORDER BY column_ordinal;
    `;

    try {
      const res = await this.query<DescribeColumnInfo>(describeQuery, [sql], targetDb);
      return res.rows;
    } catch {
      return null;
    }
  }

  enrichFieldsWithDescribe(
    fields: FieldInfo[],
    describeRows: DescribeColumnInfo[],
    currentDatabase?: string
  ): void {
    for (let i = 0; i < fields.length; i++) {
      const field = fields[i];
      const desc = describeRows[i];
      if (!desc) continue;

      const sourceTable = desc.source_table ?? '';
      const sourceColumn = desc.source_column ?? '';
      const sourceSchema = desc.source_schema ?? '';

      field.database = sourceSchema;
      field.orgTable = sourceTable;
      field.orgName = sourceColumn;
      field.isAutoIncrement = Boolean(desc.is_identity_column);
      field.isPrimaryKey = Boolean(desc.is_part_of_unique_key);
      field.isExpression = !sourceTable || !sourceColumn;

      // The column comes from another database (a cross-database synonym or three-part name). DML is
      // issued in the current database, where that table either does not exist (Msg 208) or is a
      // different table of the same name, so treat the column as having no editable origin.
      if (
        currentDatabase &&
        desc.source_database &&
        desc.source_database.toLowerCase() !== currentDatabase.toLowerCase()
      ) {
        field.isExpression = true;
        field.isEditable = false;
      }

      if (field.type === 'UDT' && desc.system_type_name) {
        field.type = desc.system_type_name.toUpperCase();
      }

      const typeLower = desc.system_type_name?.toLowerCase() ?? '';
      const isRowversion = typeLower.includes('timestamp') || typeLower.includes('rowversion');

      if (
        Boolean(desc.is_computed_column) ||
        Boolean(desc.is_identity_column) ||
        desc.is_updateable === 0 ||
        desc.is_updateable === false ||
        isRowversion
      ) {
        field.isEditable = false;
        if (Boolean(desc.is_computed_column) || isRowversion) field.isGenerated = true;
      }
    }
  }

  // ── Session & Pool Management ──────────────────────────────

  protected getMetadataPool(database?: string): Pool<Connection> {
    const db = database ? resolvePhysicalDatabase(database) : this.defaultDatabase;
    let pool = this.metadataPools.get(db);
    if (!pool) {
      pool = new Pool<Connection>({
        create: async () => {
          if (!this.config) throw new Error('Database adapter is not connected.');
          const cfg = await this.buildConnectionConfig(db);
          const conn = new Connection(cfg);
          await new Promise<void>((resolve, reject) => {
            conn.connect(err => {
              if (err) reject(enrichMssqlError(err));
              else resolve();
            });
            conn.on('error', () => {
              // Prevent unhandled error event
            });
          });
          return conn;
        },
        destroy: async (conn: Connection) => {
          bestEffortSync(() => conn.close(), 'close metadata pool connection', log);
        },
        validate: (conn: Connection) => {
          return !this.taintedPoolConns.has(conn) && conn.state?.name === 'LoggedIn';
        },
        min: 0,
        max: 4,
        // CREATE DATABASE needs an exclusive lock on `model`: a connection idling there makes it fail, so a pool for
        // `model` lets go of a connection as soon as the reaper sees it idle.
        idleTimeoutMillis: db.toLowerCase() === 'model' ? 1 : 30_000,
        acquireTimeoutMillis: 30_000
      });
      this.metadataPools.set(db, pool);
    }
    return pool;
  }

  protected async getOrCreateSession(sessionKey: string, database?: string): Promise<MssqlSession> {
    const targetDb = database ? resolvePhysicalDatabase(database) : this.defaultDatabase;
    let session = this.sessions.get(sessionKey);

    // The server (KILL, failover, idle timeout) or the network may have ended the pinned connection.
    // tedious then refuses every request with "Requests can only be made in the LoggedIn state", for good.
    // Forget it: a plain session is replaced transparently; one that held an open transaction must not
    // silently carry on in autocommit on a new connection, so say what happened instead.
    if (session && !session.busy && session.conn.state?.name !== 'LoggedIn') {
      const hadTransaction = session.conn.inTransaction;
      this.sessions.delete(sessionKey);
      const lostConn = session.conn;
      bestEffortSync(() => lostConn.close(), 'close lost session connection', log);
      session = undefined;
      if (hadTransaction) {
        throw new Error(
          'The connection to SQL Server was lost. The open transaction was rolled back; run the statements again.'
        );
      }
    }

    if (session) {
      if (session.busy) {
        throw new Error('Session is busy executing another query.');
      }
      // Check if session database context needs to be changed
      if (targetDb && session.database !== targetDb) {
        if (this.isAzure) {
          // Azure SQL Database does not support USE [db] — replace session
          const staleSession = session;
          await bestEffort(
            async () => {
              if (staleSession.conn.inTransaction) {
                const req = new Request('ROLLBACK TRAN;', () => {});
                await new Promise<void>(resolve => {
                  req.on('requestCompleted', () => resolve());
                  req.on('error', () => resolve());
                  staleSession.conn.execSqlBatch(req);
                });
              }
              staleSession.conn.close();
            },
            'replace the session connection for another database',
            log
          );

          try {
            const cfg = await this.buildConnectionConfig(targetDb);
            const newConn = new Connection(cfg);
            await new Promise<void>((resolve, reject) => {
              newConn.connect(err => {
                if (err) reject(enrichMssqlError(err));
                else resolve();
              });
              newConn.on('error', () => {});
            });

            newConn.on('databaseChange', (dbName: string) => {
              if (session) session.database = dbName;
            });

            session.conn = newConn;
            session.database = targetDb;
          } catch (err) {
            this.sessions.delete(sessionKey);
            throw err;
          }
        } else {
          // On-prem / Managed Instance: switch database using USE [db]
          const escapedDb = targetDb.replace(/\]/g, ']]');
          const useReq = new Request(`USE [${escapedDb}];`, () => {});
          await new Promise<void>((resolve, reject) => {
            useReq.on('requestCompleted', resolve);
            useReq.on('error', reject);
            session!.conn.execSqlBatch(useReq);
          });
          session.database = targetDb;
        }
      }
      session.lastUsedAt = Date.now();
      return session;
    }

    // Create a new pinned session connection
    if (!this.config) throw new Error('Database adapter is not connected.');
    const cfg = await this.buildConnectionConfig(targetDb);
    const conn = new Connection(cfg);

    await new Promise<void>((resolve, reject) => {
      conn.connect(err => {
        if (err) reject(enrichMssqlError(err));
        else resolve();
      });
      conn.on('error', () => {});
    });

    session = {
      sessionKey,
      database: targetDb,
      conn,
      busy: false,
      lastUsedAt: Date.now(),
      tranIdleSince: null,
      currentRequest: null
    };

    // Keep session database synced when user runs USE statement
    conn.on('databaseChange', (dbName: string) => {
      if (session) session.database = dbName;
    });

    this.sessions.set(sessionKey, session);
    return session;
  }

  async checkIdleSessions(now: number = Date.now()): Promise<void> {
    const sessionsToRelease: string[] = [];

    for (const [key, session] of this.sessions.entries()) {
      if (session.busy) continue;

      if (session.conn.inTransaction) {
        if (session.tranIdleSince === null) {
          session.tranIdleSince = session.lastUsedAt;
        }
        if (now - session.tranIdleSince > 60 * 60 * 1000) {
          // Idle with open transaction for > 60 min: roll back and release
          log.warn('Rolling back abandoned transaction idle for over 60 minutes', {
            sessionKey: key
          });
          sessionsToRelease.push(key);
        }
      } else {
        session.tranIdleSince = null;
        if (now - session.lastUsedAt > 30 * 60 * 1000) {
          // Idle without transaction for > 30 min: release session
          sessionsToRelease.push(key);
        }
      }
    }

    for (const key of sessionsToRelease) {
      await bestEffort(this.releaseSession(key), 'release idle session', log);
    }
  }

  protected startIdleCleanupTimer(): void {
    if (this.idleCleanupTimer) clearInterval(this.idleCleanupTimer);
    this.idleCleanupTimer = setInterval(() => {
      void bestEffort(this.checkIdleSessions(), 'release idle sessions', log);
    }, 60_000);
  }

  // ── Query Execution ────────────────────────────────────────

  async query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
    database?: string,
    onRowBatch?: (rows: T[], set?: number) => void,
    onFields?: (fields: FieldInfo[], set?: number) => void,
    _mode?: 'sql' | 'dsl' | 'esql',
    _targetIndex?: string,
    opts?: QueryExecOptions
  ): Promise<QueryResult<T>> {
    while (this.changeHolding(database)) database = await this.databaseAfterChange(database);
    if (!this.config) throw new Error('Database adapter is not connected.');

    this.lastQuerySql = sql;
    let res: QueryResult<T>;

    if (opts?.sessionKey) {
      const session = await this.getOrCreateSession(opts.sessionKey, database);
      session.busy = true;
      try {
        res = await this.executeOnConnection<T>(
          session.conn,
          sql,
          params,
          onRowBatch,
          onFields,
          session,
          opts.paramTypes,
          opts
        );
      } finally {
        session.busy = false;
        session.lastUsedAt = Date.now();
        session.tranIdleSince = null;
      }
    } else if (
      this.internalTxConn &&
      !opts?.background &&
      !opts?.readOnly &&
      (database ? resolvePhysicalDatabase(database) : this.defaultDatabase) ===
        this.internalTxDatabase
    ) {
      // Internal transactions (e.g. connection transfer, table saves) run on the pinned transaction
      // connection. Background/read-only runs stay on the metadata pool so they never join an open
      // transaction; reads aimed at another database also keep using that database's pool.
      const txConn = this.internalTxConn;
      const run = this.internalTxChain.then(() =>
        this.executeOnConnection<T>(
          txConn,
          sql,
          params,
          onRowBatch,
          onFields,
          undefined,
          opts?.paramTypes,
          opts
        )
      );
      this.internalTxChain = bestEffort(run, 'internal transaction statement', log);
      res = await run;
    } else {
      res = await this.runOnMetadataPool<T>(sql, params, database, onRowBatch, onFields, opts);
    }

    // D8: Enrich plain single SELECT/WITH query fields via describe_first_result_set.
    // Gated on opts.sessionKey — the same "real interactive tab query, not an internal read"
    // signal Phase 2a already uses for pinning a session — so catalog/completion/telemetry reads
    // (schema.ts, internal queries) never pay for a describe_first_result_set recompile they'll
    // never use; only queries the grid might actually let the user edit go through it.
    if (
      opts?.sessionKey &&
      !res.additionalResults &&
      res.fields &&
      res.fields.length > 0 &&
      isEligibleForDescribeFirstResultSet(sql)
    ) {
      try {
        const describeRows = await this.describeFirstResultSet(sql, database);
        if (describeRows && describeRows.length === res.fields.length) {
          this.enrichFieldsWithDescribe(
            res.fields,
            describeRows,
            database ? resolvePhysicalDatabase(database) : this.defaultDatabase
          );
        }
      } catch {
        // Any failure stays un-enriched
      }
    }

    return res;
  }

  protected async setConnectionLockTimeout(conn: Connection, timeoutMs: number): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      let reqError: Error | null = null;
      const req = new Request(`SET LOCK_TIMEOUT ${Math.trunc(timeoutMs)};`, err => {
        if (err) reqError = err;
      });
      req.on('error', err => {
        reqError = err;
      });
      req.on('requestCompleted', () => {
        if (reqError) reject(enrichMssqlError(reqError));
        else resolve();
      });
      conn.execSqlBatch(req);
    });
  }

  private async runOnMetadataPool<T>(
    sql: string,
    params: unknown[] | undefined,
    database: string | undefined,
    onRowBatch: ((rows: T[], set?: number) => void) | undefined,
    onFields: ((fields: FieldInfo[], set?: number) => void) | undefined,
    opts?: QueryExecOptions
  ): Promise<QueryResult<T>> {
    const pool = this.getMetadataPool(database);
    const conn = await pool.acquire().promise;
    // Only while this adapter holds an open transaction: then a background read can wait on our own
    // uncommitted locks forever. Without one, a lock wait is someone else's and keeps its old behaviour.
    const useLockTimeout = !!(opts?.background || opts?.readOnly) && !!this.internalTxConn;
    let lockTimeoutApplied = false;
    let shouldEvict = false;

    try {
      if (useLockTimeout) {
        try {
          await this.setConnectionLockTimeout(conn, BACKGROUND_LOCK_TIMEOUT_MS);
          lockTimeoutApplied = true;
        } catch (err) {
          shouldEvict = true;
          throw err;
        }
      }
      return await this.executeOnConnection<T>(
        conn,
        sql,
        params,
        onRowBatch,
        onFields,
        undefined,
        opts?.paramTypes,
        opts
      );
    } finally {
      if (lockTimeoutApplied) {
        try {
          await this.setConnectionLockTimeout(conn, -1);
        } catch (err) {
          log.warn('could not reset LOCK_TIMEOUT on a metadata pool connection; evicting it', {
            error: errorMessage(err)
          });
          shouldEvict = true;
        }
      }
      if (shouldEvict) {
        this.taintedPoolConns.add(conn);
        bestEffortSync(() => conn.close(), 'close tainted metadata pool connection', log);
      }
      pool.release(conn);
    }
  }

  protected async executeOnConnection<T>(
    conn: Connection,
    sql: string,
    params: unknown[] | undefined,
    onRowBatch?: (rows: T[], set?: number) => void,
    onFields?: (fields: FieldInfo[], set?: number) => void,
    session?: MssqlSession,
    paramTypes?: (string | undefined)[],
    opts?: QueryExecOptions
  ): Promise<QueryResult<T>> {
    const startTime = Date.now();
    const messages: string[] = [];
    const resultSets: ResultSetCollector[] = [];

    let currentSetIndex = -1;
    let currentSetColumns: string[] = [];
    let currentSetMeta: MssqlColumnMeta[] = [];
    let currentBatch: T[] = [];
    let hasColumnsInCurrentStatement = false;
    let fallbackAffectedRows: number | undefined;
    let sessionDatabase: string | undefined;

    const maxRows =
      typeof opts?.maxRows === 'number' && opts.maxRows >= 0 ? opts.maxRows : undefined;
    let firstSetRowCount = 0;
    let truncatedByMaxRows = false;

    const onInfo = (token: MssqlErrorToken) => {
      if (token?.message) messages.push(token.message);
    };

    const onDbChange = (dbName: string) => {
      sessionDatabase = dbName;
      if (session) session.database = dbName;
    };

    conn.on('infoMessage', onInfo);
    conn.on('databaseChange', onDbChange);

    let requestError: Error | null = null;
    const request = new Request(sql, err => {
      if (err) requestError = err;
    });

    const activeReq = { conn, request };
    this.activeRequests.add(activeReq);
    if (session) session.currentRequest = request;

    const queryId =
      typeof opts?.queryId === 'string' && opts.queryId.length > 0 ? opts.queryId : undefined;
    let activeQuery: { conn: Connection; request: Request; cancelledByUser?: boolean } | undefined;
    if (queryId) {
      activeQuery = { conn, request };
      this.activeQueries.set(queryId, activeQuery);
    }

    try {
      request.on('columnMetadata', (columns: unknown) => {
        if (onRowBatch && currentBatch.length > 0) {
          onRowBatch(currentBatch, currentSetIndex);
          currentBatch = [];
        }

        hasColumnsInCurrentStatement = true;
        currentSetIndex++;

        const colList: MssqlColumnMeta[] = Array.isArray(columns)
          ? columns
          : Object.values(columns || {});
        const rawNames = colList.map(c => c?.colName ?? '');
        currentSetColumns = dedupeColumnNames(rawNames);
        currentSetMeta = colList;

        const fields: FieldInfo[] = colList.map((col, idx) => {
          const type = tediousRuntimeTypeToDisplayName(
            col?.type?.name,
            col?.udtInfo?.typeName,
            col?.dataLength
          );
          const lossy = checkMssqlLossyType(col || {});
          const f: FieldInfo = {
            name: currentSetColumns[idx],
            type,
            nullable: ((col.flags ?? 0) & 1) !== 0,
            length: col.dataLength,
            isPrimaryKey: false,
            isAutoIncrement: false
          };
          if (lossy.isLossy) {
            f.isLossy = true;
            f.lossyReason = lossy.lossyReason;
          }
          const temporal = mssqlTemporalKind(col || {});
          if (temporal) f.temporal = temporal;
          return f;
        });

        resultSets[currentSetIndex] = { fields, rows: [] };
        if (onFields) {
          onFields(fields, currentSetIndex);
        }
      });

      request.on('row', (columns: MssqlRowColumn[]) => {
        if (currentSetIndex === -1) {
          currentSetIndex = 0;
          resultSets[0] = { fields: [], rows: [] };
        }

        if (currentSetIndex === 0 && maxRows !== undefined) {
          firstSetRowCount++;
          if (firstSetRowCount > maxRows) {
            if (!truncatedByMaxRows) {
              truncatedByMaxRows = true;
              bestEffortSync(() => conn.cancel(), 'cancel after row limit', log);
            }
            return;
          }
        }

        const rowObj: Record<string, unknown> = {};
        for (let i = 0; i < columns.length; i++) {
          const colName = currentSetColumns[i] ?? `col_${i}`;
          let val = columns[i]?.value;
          const meta = currentSetMeta[i];
          if (Buffer.isBuffer(val)) {
            val = udtText(val, meta?.udtInfo?.typeName) ?? '0x' + val.toString('hex');
          }
          const typeName = meta?.type?.name as string | undefined;
          val = exactTemporalValue(val, typeName, meta?.scale, meta?.dataLength);
          val = plainLargeNumber(val, typeName);
          rowObj[colName] = val;
        }

        if (onRowBatch) {
          currentBatch.push(rowObj as T);
          if (currentBatch.length >= 100) {
            onRowBatch(currentBatch, currentSetIndex);
            currentBatch = [];
          }
        } else {
          resultSets[currentSetIndex].rows.push(rowObj);
        }
      });

      const onDone = (rowCount: number | undefined) => {
        if (hasColumnsInCurrentStatement) {
          if (currentSetIndex >= 0 && resultSets[currentSetIndex]) {
            resultSets[currentSetIndex].rowCount =
              rowCount ?? resultSets[currentSetIndex].rows.length;
          }
          hasColumnsInCurrentStatement = false;
        } else {
          if (rowCount !== undefined && rowCount >= 0) {
            messages.push(`(${rowCount} row${rowCount === 1 ? '' : 's'} affected)`);
            if (resultSets.length === 0) {
              fallbackAffectedRows = rowCount;
            }
          }
        }
      };

      request.on('doneInProc', onDone);
      request.on('doneProc', onDone);
      request.on('done', onDone);

      // Parameter binding
      const hasParams = params && params.length > 0;
      if (hasParams) {
        params.forEach((param, index) => {
          const paramName = `__p${index + 1}`;
          const declaredType = paramTypes?.[index];
          if (declaredType) {
            const type = mapDeclaredTypeToTedious(declaredType);
            const options = parseDeclaredTypeOptions(declaredType);
            request.addParameter(paramName, type, param === undefined ? null : param, options);
          } else {
            const { type, value } = inferTediousType(param);
            request.addParameter(paramName, type, value);
          }
        });
      }

      await new Promise<void>((resolve, reject) => {
        request.on('requestCompleted', () => {
          if (activeQuery?.cancelledByUser) {
            reject(requestError || new Error('Canceled.'));
          } else if (truncatedByMaxRows) {
            resolve();
          } else if (requestError) {
            reject(requestError);
          } else {
            resolve();
          }
        });
        request.on('error', err => {
          requestError = err;
        });

        if (hasParams) {
          conn.execSql(request);
        } else {
          conn.execSqlBatch(request);
        }
      });

      if (onRowBatch && currentBatch.length > 0) {
        onRowBatch(currentBatch, currentSetIndex);
        currentBatch = [];
      }
    } catch (err) {
      const enriched = enrichMssqlError(err);
      if (activeQuery?.cancelledByUser) {
        enriched.code = 'ECANCEL';
        enriched.cause = err;
      }
      // PRINT / low-severity RAISERROR output that came before the failure is part of what the batch said
      // (SSMS shows it above the error); throwing only the error would lose it.
      if (messages.length > 0) enriched.message = `${messages.join('\n')}\n${enriched.message}`;
      throw enriched;
    } finally {
      this.activeRequests.delete(activeReq);
      if (session) session.currentRequest = null;
      if (queryId) {
        this.activeQueries.delete(queryId);
      }
      conn.off('infoMessage', onInfo);
      conn.off('databaseChange', onDbChange);
    }

    const executionTimeMs = Date.now() - startTime;

    if (resultSets.length === 0) {
      return {
        rows: [] as T[],
        fields: [],
        rowCount: 0,
        affectedRows: fallbackAffectedRows,
        executionTimeMs,
        sql,
        messages: messages.length ? messages : undefined,
        sessionDatabase,
        openTransaction: conn.inTransaction,
        ...(truncatedByMaxRows ? { truncated: true } : {})
      };
    }

    const primaryResult: QueryResult<T> = {
      rows: (onRowBatch ? [] : resultSets[0].rows) as T[],
      fields: resultSets[0].fields,
      rowCount: truncatedByMaxRows
        ? maxRows!
        : (resultSets[0].rowCount ?? resultSets[0].rows.length),
      affectedRows: resultSets[0].affectedRows ?? fallbackAffectedRows,
      executionTimeMs,
      sql,
      messages: messages.length ? messages : undefined,
      sessionDatabase,
      openTransaction: conn.inTransaction,
      ...(truncatedByMaxRows ? { truncated: true } : {})
    };

    if (resultSets.length > 1) {
      primaryResult.additionalResults = resultSets.slice(1).map(set => ({
        rows: (onRowBatch ? [] : set.rows) as T[],
        fields: set.fields,
        rowCount: set.rowCount ?? set.rows.length,
        affectedRows: set.affectedRows,
        executionTimeMs,
        sql,
        sessionDatabase,
        openTransaction: conn.inTransaction
      }));
    }

    return primaryResult;
  }

  /**
   * Retrieves estimated or actual execution plan for the query.
   *
   * Estimated mode:
   * - Executes SET SHOWPLAN_XML ON on a short-lived internal throwaway session.
   * - Compiles the target SQL batch (returning Showplan XML instead of executing).
   * - Guarantees SET SHOWPLAN_XML OFF and releaseSession in finally.
   *
   * Actual mode:
   * - Executes SET STATISTICS XML ON on the tab's session (sessionKey = tabId).
   * - Runs the target SQL batch for real on the tab's session.
   * - Peels off the trailing Showplan XML result set into QueryResult.plans.
   * - Guarantees SET STATISTICS XML OFF on the tab's session in finally.
   */
  async getQueryPlan(
    sql: string,
    params: unknown[] | undefined,
    database: string | undefined,
    mode: 'estimated' | 'actual',
    sessionKey: string,
    paramTypes?: (string | undefined)[]
  ): Promise<QueryResult> {
    if (mode === 'estimated') {
      const throwawayKey = `__plan_${sessionKey}_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      let planResult: QueryResult;
      try {
        await this.query(
          'SET SHOWPLAN_XML ON;',
          [],
          database,
          undefined,
          undefined,
          undefined,
          undefined,
          { sessionKey: throwawayKey }
        );
        planResult = await this.query(
          sql,
          params,
          database,
          undefined,
          undefined,
          undefined,
          undefined,
          { sessionKey: throwawayKey, paramTypes }
        );
      } finally {
        try {
          await this.query(
            'SET SHOWPLAN_XML OFF;',
            [],
            database,
            undefined,
            undefined,
            undefined,
            undefined,
            { sessionKey: throwawayKey }
          );
        } catch {
          // Ignore error during SHOWPLAN_XML OFF to ensure releaseSession always runs
        } finally {
          await this.releaseSession(throwawayKey);
        }
      }

      const plans: string[] = [];
      if (planResult.rows && planResult.rows.length > 0) {
        for (const row of planResult.rows) {
          const val = Object.values(row)[0];
          if (typeof val === 'string' && val.trim().length > 0) {
            plans.push(val);
          }
        }
      }
      if (planResult.additionalResults) {
        for (const set of planResult.additionalResults) {
          for (const row of set.rows) {
            const val = Object.values(row)[0];
            if (typeof val === 'string' && val.trim().length > 0) {
              plans.push(val);
            }
          }
        }
      }

      return {
        rows: [],
        fields: [],
        rowCount: 0,
        executionTimeMs: planResult.executionTimeMs,
        sql,
        plans
      };
    } else {
      // Actual plan: run on tab's pinned session
      let result: QueryResult;
      try {
        await this.query(
          'SET STATISTICS XML ON;',
          [],
          database,
          undefined,
          undefined,
          undefined,
          undefined,
          { sessionKey }
        );
        result = await this.query(
          sql,
          params,
          database,
          undefined,
          undefined,
          undefined,
          undefined,
          { sessionKey, paramTypes }
        );
      } finally {
        try {
          await this.query(
            'SET STATISTICS XML OFF;',
            [],
            database,
            undefined,
            undefined,
            undefined,
            undefined,
            { sessionKey }
          );
        } catch {
          // The flag may still be on; drop the tab's session so the next run gets a clean one.
          await bestEffort(
            this.releaseSession(sessionKey),
            'release the session after failed statistics reset',
            log
          );
        }
      }

      const plans: string[] = [];
      if (result.additionalResults && result.additionalResults.length > 0) {
        const remainingAdditional: QueryResult[] = [];
        for (const set of result.additionalResults) {
          if (isShowplanResultSet(set)) {
            const xml = Object.values(set.rows[0])[0] as string;
            plans.push(xml);
          } else {
            remainingAdditional.push(set);
          }
        }
        result.additionalResults = remainingAdditional.length > 0 ? remainingAdditional : undefined;
      }

      if (isShowplanResultSet(result)) {
        const xml = Object.values(result.rows[0])[0] as string;
        plans.push(xml);
        const next = result.additionalResults?.shift();
        if (next) {
          const { additionalResults } = result;
          Object.assign(result, next, {
            additionalResults: additionalResults?.length ? additionalResults : undefined
          });
        } else {
          result.rows = [];
          result.fields = [];
          result.rowCount = 0;
        }
      }

      result.plans = plans;
      return result;
    }
  }

  // ── Internal Transaction Controls ──────────────────────────

  async beginTransaction(database?: string): Promise<void> {
    while (this.changeHolding(database)) database = await this.databaseAfterChange(database);
    if (this.internalTxConn) {
      throw new Error('A transaction is already open.');
    }
    const targetDb = database ? resolvePhysicalDatabase(database) : this.defaultDatabase;
    const cfg = await this.buildConnectionConfig(targetDb);
    const conn = new Connection(cfg);

    try {
      await new Promise<void>((resolve, reject) => {
        conn.connect(err => {
          if (err) reject(enrichMssqlError(err));
          else resolve();
        });
        conn.on('error', () => {});
      });
    } catch (err) {
      try {
        conn.close();
      } catch {
        // already closed
      }
      throw err;
    }

    await new Promise<void>((resolve, reject) => {
      conn.beginTransaction(err => {
        if (err) {
          try {
            conn.close();
          } catch {
            // already closed
          }
          reject(enrichMssqlError(err));
        } else resolve();
      });
    });

    this.internalTxConn = conn;
    this.internalTxDatabase = targetDb;
  }

  async commit(): Promise<void> {
    if (!this.internalTxConn) throw new Error('No transaction open.');
    const conn = this.internalTxConn;
    this.internalTxConn = null;
    this.internalTxDatabase = null;

    // Queries already routed onto this connection (background metadata reads run while a save is open)
    // are queued on internalTxChain. A connection takes one request at a time, so wait for them: sending
    // COMMIT/ROLLBACK into a request in flight fails with "Requests can only be made in the LoggedIn state".
    // The connection is un-routed above, so nothing new joins the queue while we wait.
    await this.internalTxChain;

    try {
      await new Promise<void>((resolve, reject) => {
        conn.commitTransaction(err => {
          if (err) reject(enrichMssqlError(err));
          else resolve();
        });
      });
    } finally {
      conn.close();
    }
  }

  async rollback(): Promise<void> {
    if (!this.internalTxConn) throw new Error('No transaction open.');
    const conn = this.internalTxConn;
    this.internalTxConn = null;
    this.internalTxDatabase = null;

    // Queries already routed onto this connection (background metadata reads run while a save is open)
    // are queued on internalTxChain. A connection takes one request at a time, so wait for them: sending
    // COMMIT/ROLLBACK into a request in flight fails with "Requests can only be made in the LoggedIn state".
    // The connection is un-routed above, so nothing new joins the queue while we wait.
    await this.internalTxChain;

    try {
      await new Promise<void>((resolve, reject) => {
        conn.rollbackTransaction(err => {
          if (err) reject(enrichMssqlError(err));
          else resolve();
        });
      });
    } finally {
      conn.close();
    }
  }

  // ── Dialect Helpers ────────────────────────────────────────

  quoteIdentifier(name: string): string {
    return `[${name.replace(/\]/g, ']]')}]`;
  }

  getTypeKeywords(): string[] {
    return [
      'BIGINT',
      'BINARY',
      'BIT',
      'CHAR',
      'DATE',
      'DATETIME',
      'DATETIME2',
      'DATETIMEOFFSET',
      'DECIMAL',
      'FLOAT',
      'IMAGE',
      'INT',
      'MONEY',
      'NCHAR',
      'NTEXT',
      'NUMERIC',
      'NVARCHAR',
      'REAL',
      'ROWVERSION',
      'SMALLDATETIME',
      'SMALLINT',
      'SMALLMONEY',
      'TEXT',
      'TIME',
      'TINYINT',
      'UNIQUEIDENTIFIER',
      'VARBINARY',
      'VARCHAR',
      'XML',
      'JSON',
      'VECTOR'
    ];
  }

  async getDefaultSchema(): Promise<string> {
    return this.defaultSchema || 'dbo';
  }
}
