// ──────────────────────────────────────────────
// DuckDBAdapterCore — connection lifecycle, cancellation, transactions and dialect helpers shared by every other
// DuckDBAdapter.*.ts file. Each of those mixins types `this` as the composed DuckDBAdapter and leans on this class.
//
// One DuckDBInstance per adapter, always. Two instances of one file in one process open without any error and
// then fight over it, and WorkerProxyAdapter already gives each
// connection its own utility process, so `connect()` refuses to open a second instance rather than leak one.
// ──────────────────────────────────────────────

import { existsSync } from 'node:fs';
import { basename, extname } from 'path';
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';
import type { ConnectionConfig } from '@shared/types/connection.types';
import {
  DUCKDB_TYPE_KEYWORDS,
  cancelledError,
  duckdbError,
  planDuckdbOpen,
  toDuckdbError,
  type DuckdbOpenPlan
} from '@ext/dialect-duckdb/shared';
import { ConnectionLock } from './connectionLock';
import { TabSessions, type ConnectionPlace } from './duckdbTabSessions';
import { bindParameters, convertChunkRows, rowsToObjects } from './duckdbValues';

export class DuckDBAdapterCore {
  readonly dialect = 'duckdb' as const;

  instance: DuckDBInstance | null = null;
  /** What has no session of its own: grid saves, the editors, menu commands. A query tab has its own ({@link tabs}). */
  main: DuckDBConnection | null = null;
  /** Catalog introspection. A separate connection, so it never waits behind (or joins) the user's query or transaction. */
  meta: DuckDBConnection | null = null;

  plan: DuckdbOpenPlan | null = null;
  filePath = '';
  /** The catalog name DuckDB gave the file (read from the engine, not guessed from the file name). */
  dbName = '';
  readOnly = false;
  allowExtensionInstall = false;

  readonly tabs = new TabSessions(() => this.newConnection());
  /** Where {@link main} stands. */
  mainPlace: ConnectionPlace = {};
  /** True between BEGIN and COMMIT/ROLLBACK issued through {@link beginTransaction}. */
  inTransaction = false;

  /** Serialises work on {@link main} and {@link meta}: a connection holds one open result at a time. */
  mainLock = new ConnectionLock();
  metaLock = new ConnectionLock();

  /** Connections currently executing a statement, by the caller's `queryId`. */
  running = new Map<string, DuckDBConnection>();
  /** Query ids waiting for their turn on {@link main}; cancelling one means it never starts. */
  queued = new Set<string>();
  /** Query ids whose cancellation was requested, so a late interrupt surfaces as ECANCEL. */
  cancelledQueryIds = new Set<string>();

  private querySeq = 0;

  /** Allocates a monotonic internal id so every query can be tracked and terminated. */
  allocateQueryId(): string {
    return `__duckdb_query_${++this.querySeq}`;
  }

  // ── Connection ────────────────────────────

  async connect(config: ConnectionConfig, _password: string): Promise<void> {
    if (this.instance) {
      throw duckdbError(
        'DUCKDB_BAD_OPTION',
        'DuckDB: this adapter already has a database open. Disconnect first.'
      );
    }
    const plan = planDuckdbOpen(config, existsSync);
    try {
      this.instance = await DuckDBInstance.create(plan.path, plan.options);
      this.plan = plan;
      this.filePath = plan.path;
      this.readOnly = plan.readOnly;
      this.allowExtensionInstall = plan.allowExtensionInstall;
      this.main = await this.newConnection();
      this.meta = await this.newConnection();
      const row = await this.metaRows<{ name: string }>('SELECT current_database() AS name');
      this.dbName = row[0]?.name || this.defaultCatalogName(plan.path);
      this.mainPlace = {};
    } catch (err) {
      await this.disconnect();
      throw toDuckdbError(err);
    }
  }

  /** What DuckDB names a file's catalog when the engine can't be asked: the file name without its extension. */
  private defaultCatalogName(path: string): string {
    if (path === ':memory:') return 'memory';
    const base = basename(path);
    const ext = extname(base);
    return ext ? base.slice(0, -ext.length) : base;
  }

  /** A new connection with the session settings every Darang connection shares (UTC). */
  async newConnection(): Promise<DuckDBConnection> {
    const instance = this.requireInstance();
    const conn = await instance.connect();
    try {
      for (const stmt of this.plan?.sessionStatements ?? []) await conn.run(stmt);
    } catch (err) {
      conn.closeSync();
      throw err;
    }
    return conn;
  }

  async disconnect(): Promise<void> {
    for (const conn of this.running.values()) {
      try {
        conn.interrupt();
      } catch {
        /* ignore */
      }
    }
    await this.tabs.clear();
    this.running.clear();
    this.queued.clear();
    this.cancelledQueryIds.clear();
    this.mainLock = new ConnectionLock();
    this.metaLock = new ConnectionLock();
    for (const conn of [this.main, this.meta]) {
      try {
        conn?.closeSync();
      } catch {
        /* ignore */
      }
    }
    this.main = null;
    this.meta = null;
    if (this.instance) {
      try {
        this.instance.closeSync();
      } catch {
        /* ignore */
      }
      this.instance = null;
    }
    this.plan = null;
    this.inTransaction = false;
    this.mainPlace = {};
    this.allowExtensionInstall = false;
  }

  async close(): Promise<void> {
    return this.disconnect();
  }

  async ping(): Promise<boolean> {
    try {
      await this.metaRows('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async getVersion(): Promise<string> {
    const rows = await this.metaRows<{ v: string }>('SELECT version() AS v');
    return `DuckDB ${rows[0]?.v ?? ''}`.trim();
  }

  // ── Cancellation ──────────────────────────

  /** Interrupts whatever is running on the user's connection and on every background one. */
  async terminate(): Promise<void> {
    for (const id of this.queued) {
      this.cancelledQueryIds.add(id);
    }
    for (const [id, conn] of this.running) {
      this.cancelledQueryIds.add(id);
      try {
        conn.interrupt();
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * Cancels the one query started with `opts.queryId === queryId`. `interrupt()` stops whatever runs on that
   * connection, which is the one query: a tab and a background query have a connection of their own, which runs one
   * statement at a time.
   */
  async cancelQuery(queryId: string): Promise<boolean> {
    if (this.queued.has(queryId)) {
      // Still waiting for its connection: it will see this when its turn comes and not start.
      this.cancelledQueryIds.add(queryId);
      return true;
    }
    const conn = this.running.get(queryId);
    if (!conn) return false;
    this.cancelledQueryIds.add(queryId);
    try {
      conn.interrupt();
    } catch {
      return false;
    }
    return true;
  }

  /** Throws ECANCEL if this query was cancelled between two of its statements. */
  throwIfCancelled(queryId?: string): void {
    if (queryId && this.cancelledQueryIds.has(queryId)) throw cancelledError();
  }

  // ── Query tabs ────────────────────────────

  async releaseSession(sessionKey: string): Promise<void> {
    await this.tabs.release(sessionKey);
  }

  async resolveSessionTransaction(sessionKey: string, commit: boolean): Promise<void> {
    try {
      await this.tabs.resolve(sessionKey, commit);
    } catch (err) {
      throw toDuckdbError(err);
    }
  }

  // ── Transactions ──────────────────────────

  /** Runs one statement on the user's connection once any running query has finished with it. */
  private async runOnMain(sql: string): Promise<void> {
    const conn = this.requireMain();
    const release = await this.mainLock.acquire();
    try {
      await conn.run(sql);
    } finally {
      release();
    }
  }

  async beginTransaction(_database?: string): Promise<void> {
    await this.runOnMain('BEGIN TRANSACTION');
    this.inTransaction = true;
  }

  async commit(): Promise<void> {
    try {
      await this.runOnMain('COMMIT');
    } finally {
      this.inTransaction = false;
    }
  }

  async rollback(): Promise<void> {
    try {
      await this.runOnMain('ROLLBACK');
    } catch {
      /* nothing to roll back */
    } finally {
      this.inTransaction = false;
    }
  }

  /**
   * Points a connection at the catalog (and schema) a query was asked to run in. `database` is `catalog` or
   * `catalog::schema`, the convention every schema-having adapter uses. A connection that lasts has a `place`: the same
   * request again changes nothing, so that a `USE` or `SET schema` of the user stays.
   */
  async applyUse(
    conn: DuckDBConnection,
    database: string | undefined,
    place?: ConnectionPlace
  ): Promise<void> {
    const [catalog, schema] = (database ?? '').split('::');
    if (!catalog || place?.request === database) return;
    const target = schema
      ? `${this.quoteIdentifier(catalog)}.${this.quoteIdentifier(schema)}`
      : this.quoteIdentifier(catalog);
    await conn.run(`USE ${target}`);
    if (place) Object.assign(place, { request: database, catalog });
  }

  /** After a statement that may have moved the connection: the catalog it is in now, when that is another one. */
  async followUse(conn: DuckDBConnection, place: ConnectionPlace): Promise<string | undefined> {
    const [[catalog]] = (await conn.runAndReadAll('SELECT current_database()')).getRowsJson();
    if (typeof catalog !== 'string' || catalog === place.catalog) return undefined;
    Object.assign(place, { request: catalog, catalog });
    return catalog;
  }

  // ── Catalog queries ───────────────────────

  /** Rows of an introspection query on the {@link meta} connection, as plain objects (integers normalised). */
  async metaRows<T = Record<string, unknown>>(sql: string, values?: unknown[]): Promise<T[]> {
    const conn = this.requireMeta();
    const release = await this.metaLock.acquire();
    try {
      const prepared = await conn.prepare(sql);
      if (values?.length) bindParameters(prepared, values);
      const result = await prepared.stream();
      const names = result.deduplicatedColumnNames();
      const types = result.columnTypes();
      const out: T[] = [];
      try {
        for (;;) {
          const chunk = await result.fetchChunk();
          if (!chunk || chunk.rowCount === 0) break;
          out.push(...rowsToObjects<T>(convertChunkRows(chunk, types), names));
        }
      } finally {
        result.closeSync();
      }
      return out;
    } catch (err) {
      throw toDuckdbError(err);
    } finally {
      release();
    }
  }

  // ── Dialect helpers ───────────────────────

  quoteIdentifier(name: string): string {
    return `"${name.replace(/"/g, '""')}"`;
  }

  getTypeKeywords(): string[] {
    return [...DUCKDB_TYPE_KEYWORDS];
  }

  async getDefaultSchema(): Promise<string | undefined> {
    return 'main';
  }

  // ── Internal ──────────────────────────────

  requireInstance(): DuckDBInstance {
    if (!this.instance)
      throw duckdbError('DUCKDB_NOT_CONNECTED', 'DuckDB: not connected. Call connect() first.');
    return this.instance;
  }

  requireMain(): DuckDBConnection {
    if (!this.main)
      throw duckdbError('DUCKDB_NOT_CONNECTED', 'DuckDB: not connected. Call connect() first.');
    return this.main;
  }

  requireMeta(): DuckDBConnection {
    if (!this.meta)
      throw duckdbError('DUCKDB_NOT_CONNECTED', 'DuckDB: not connected. Call connect() first.');
    return this.meta;
  }
}
