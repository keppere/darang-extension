// ──────────────────────────────────────────────
// SQLiteAdapterCore — connection lifecycle, transactions, and dialect helpers shared by every
// other SQLiteAdapter.*.ts file. Every other file's methods are typed `this: SQLiteAdapter`
// (the fully composed class from SQLiteAdapter.ts) and rely on this class for connection state.
// ──────────────────────────────────────────────

import Database from 'better-sqlite3';
import { basename, extname } from 'path';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { bestEffortSync } from '@shared/utils/async';
import { log as rootLog } from '@host/worker/log';
import type { SqliteOptions } from '../shared/sqliteConfig';
import { AsyncMutex } from './asyncMutex';
import { databaseList, Handles } from './handles';
import { TabSessions } from './tabSessions';

const log = rootLog.child('sqlite');

const attachedList = (db: Database.Database) =>
  JSON.stringify(databaseList(db).filter(({ name }) => name !== 'main' && name !== 'temp'));

export class SQLiteAdapterCore {
  readonly dialect = 'sqlite' as const;

  db: Database.Database | null = null;
  /**
   * Dedicated secondary handle for file-backed read-only queries (`opts.readOnly === true`).
   * Created lazily, cached on the adapter, and invalidated whenever attachments or paths change.
   */
  readOnlyDb: Database.Database | null = null;
  /**
   * Dedicated secondary handle for file-backed background queries (`opts.background === true`
   * without `opts.readOnly`) that run while `this.db` holds an open transaction, so they see only
   * committed data. Writes are still allowed when the main connection is writable.
   */
  backgroundDb: Database.Database | null = null;

  filePath = '';
  dbName = '';
  /** True when the database has no backing file (`:memory:` or temporary), where a second handle sees a separate empty DB. */
  isEphemeral = false;
  /** Whether this connection was opened read-only (from {@link SqliteOptions.readOnly}). */
  readOnly = false;
  /** Whether the explorer should surface `sqlite_*` internal objects for this connection. */
  showSystemObjects = false;

  /** Stored SQLite options from connect(), reused when creating secondary read-only handles. */
  sqliteOptions: SqliteOptions = {};
  /** Stored extensions loaded on connect(), re-applied to secondary read-only handles. */
  loadedExtensions: string[] = [];
  /** File paths for attached databases, keyed by alias. */
  attachedPaths = new Map<string, string>();

  /**
   * Mutex to serialize query execution on `:memory:` databases while `PRAGMA query_only = ON`
   * is held across event loop yields.
   */
  readonly memoryMutex = new AsyncMutex();

  /**
   * Set by {@link terminate} and checked by the row-streaming loop in `query()`. better-sqlite3
   * is synchronous, so the only place a running query can be interrupted is at the `await` the
   * stream loop yields between batches — which is also when a queued `terminate` message from
   * the main process gets a chance to run.
   */
  cancelRequested = false;

  /**
   * IDs of queries currently executing. Tracked so {@link cancelQuery} can identify
   * running statements and reject unknown/finished IDs.
   */
  runningQueryIds = new Set<string>();

  /**
   * IDs of queries whose cancellation was requested via {@link cancelQuery}.
   */
  cancelledQueryIds = new Set<string>();

  readonly handles = new Handles();
  /** The attached files that the other handles were told of. */
  private knownAttached = '';

  readonly tabSessions = new TabSessions(
    {
      shared: () => this.requireDb(),
      openSecond: () => (this.hasSecondHandle() ? this.openTabDb() : undefined),
      onAttachedChange: () => this.onAttachedChange()
    },
    this.handles
  );

  // ── Connection ────────────────────────────

  async connect(config: ConnectionConfig, _password: string): Promise<void> {
    await this.disconnect();
    const path = config.filePath || ':memory:';
    this.filePath = path;
    this.showSystemObjects = config.showSystemObjects ?? false;

    if (path === ':memory:') {
      this.dbName = ':memory:';
    } else {
      const base = basename(path);
      const ext = extname(base);
      this.dbName = ext ? base.slice(0, -ext.length) : base;
    }

    const opts: SqliteOptions = config.sqliteOptions ?? {};
    this.sqliteOptions = opts;
    this.readOnly = !!opts.readOnly && path !== ':memory:';
    this.loadedExtensions =
      config.sqliteAllowExtensions && config.sqliteExtensions?.length
        ? [...config.sqliteExtensions]
        : [];
    this.isEphemeral = path === ':memory:';

    try {
      const db = new Database(path, {
        readonly: this.readOnly,
        fileMustExist: !!opts.fileMustExist && path !== ':memory:',
        timeout: this.configuredBusyTimeout()
      });
      this.db = this.handles.add(db);

      // `foreign_keys` is a per-connection setting and safe on a read-only handle. Darang
      // defaults it ON (matching every other dialect); the option can turn it off.
      this.db.pragma(`foreign_keys = ${opts.foreignKeys === false ? 'OFF' : 'ON'}`);

      // `journal_mode` / `synchronous` write to the database, so skip them read-only.
      if (!this.readOnly) {
        if (opts.journalMode) this.db.pragma(`journal_mode = ${opts.journalMode.toUpperCase()}`);
        if (opts.synchronous) this.db.pragma(`synchronous = ${opts.synchronous.toUpperCase()}`);
      }
      if (typeof opts.cacheSize === 'number') {
        this.db.pragma(`cache_size = ${Math.trunc(opts.cacheSize)}`);
      }

      // Opt-in loadable extensions — off unless the connection explicitly allows them.
      for (const ext of this.loadedExtensions) {
        this.db.loadExtension(ext);
      }

      // Verify it works
      this.db.prepare('SELECT 1').get();

      const mainDbInfo = databaseList(this.db).find(d => d.name === 'main');
      this.isEphemeral = !mainDbInfo?.file;
      this.knownAttached = attachedList(this.db);
    } catch (err) {
      this.handles.closeAll();
      this.db = null;
      throw err;
    }
  }

  /** Requests cancellation of the query currently streaming rows. See {@link cancelRequested}. */
  async terminate(): Promise<void> {
    this.cancelRequested = true;
  }

  /**
   * Cancel the one running query that was started with `opts.queryId === queryId`.
   *
   * Note: better-sqlite3 runs synchronously on the worker thread. A statement
   * that is not being iterated cannot be interrupted, and a cancel message is
   * only processed while the loop yields (every N batches via setImmediate).
   */
  async cancelQuery(queryId: string): Promise<boolean> {
    try {
      if (!this.runningQueryIds.has(queryId)) {
        return false;
      }
      this.cancelledQueryIds.add(queryId);
      return true;
    } catch {
      return false;
    }
  }

  /** Throws the interrupt error (recognised by worker.ts) if a cancel was requested, and clears it. */
  throwIfCancelled(queryId?: string): void {
    if (queryId && this.cancelledQueryIds.has(queryId)) {
      const err: Error & { code?: string } = new Error(
        'Query execution was interrupted by user request.'
      );
      err.code = 'ECANCEL';
      throw err;
    }
    if (this.cancelRequested) {
      this.cancelRequested = false;
      throw new Error('Query execution was interrupted by user request.');
    }
  }

  async disconnect(): Promise<void> {
    this.tabSessions.clear();
    this.handles.closeAll();
    this.db = null;
    this.readOnlyDb = null;
    this.backgroundDb = null;
    this.isEphemeral = false;
    this.attachedPaths.clear();
    this.runningQueryIds.clear();
    this.cancelledQueryIds.clear();
  }

  async close(): Promise<void> {
    return this.disconnect();
  }

  async ping(): Promise<boolean> {
    try {
      this.requireDb().prepare('SELECT 1').get();
      return true;
    } catch {
      return false;
    }
  }

  async getVersion(): Promise<string> {
    const row = this.requireDb().prepare('SELECT sqlite_version() AS v').get() as { v: string };
    return `SQLite ${row.v}`;
  }

  // ── Transactions ──────────────────────────

  async beginTransaction(_database?: string): Promise<void> {
    // SQLite is single-file — the `database` hint used by the networked adapters is irrelevant.
    this.tabSessions.requireSharedFree();
    this.requireDb().prepare('BEGIN TRANSACTION').run();
  }

  async commit(): Promise<void> {
    this.explainingLocks(() => this.requireDb().prepare('COMMIT').run());
  }

  async rollback(): Promise<void> {
    // After a save that was refused because of the transaction of a tab, which stays as it is.
    if (this.tabSessions.isSharedOwned()) return;
    try {
      this.requireDb().prepare('ROLLBACK').run();
    } catch {
      /* ignore */
    }
  }

  /** Ends the transaction of a query tab, for the question asked when the tab closes. */
  async resolveSessionTransaction(sessionKey: string, commit: boolean): Promise<void> {
    this.tabSessions.resolve(sessionKey, commit);
  }

  /** A query tab closed. */
  async releaseSession(sessionKey: string): Promise<void> {
    this.tabSessions.release(sessionKey);
  }

  /** Runs a change on the shared handle, outside any transaction of a query tab; a lock that a tab holds is named in the error. */
  explainingLocks<T>(work: () => T): T {
    this.tabSessions.requireSharedFree();
    try {
      return work();
    } catch (err) {
      throw this.tabSessions.explain(err, this.requireDb());
    }
  }

  // ── Dialect Helpers ───────────────────────

  quoteIdentifier(name: string): string {
    return `"${name.replace(/"/g, '""')}"`;
  }

  getTypeKeywords(): string[] {
    return [
      // SQLite type affinities
      'TEXT',
      'INTEGER',
      'REAL',
      'BLOB',
      'NUMERIC',
      // Common aliases recognised by SQLite affinity rules
      'INT',
      'TINYINT',
      'SMALLINT',
      'MEDIUMINT',
      'BIGINT',
      'INT2',
      'INT8',
      'CHARACTER',
      'VARCHAR',
      'NCHAR',
      'NVARCHAR',
      'CLOB',
      'DOUBLE',
      'FLOAT',
      'DECIMAL',
      'BOOLEAN',
      'DATE',
      'DATETIME',
      'TIMESTAMP'
    ];
  }

  // ── ATTACH DATABASE ───────────────────────

  async attachDatabase(alias: string, filePath: string): Promise<void> {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)) {
      throw new Error(`Invalid attach alias "${alias}" — use letters, digits and underscores.`);
    }
    if (alias === 'main' || alias === 'temp' || alias === this.dbName) {
      throw new Error(`Alias "${alias}" is reserved.`);
    }
    this.requireDb().prepare(`ATTACH DATABASE ? AS "${alias}"`).run(filePath);
    this.attachedPaths.set(alias, filePath);
    this.onAttachedChange();
  }

  async detachDatabase(alias: string): Promise<void> {
    this.requireDb()
      .prepare(`DETACH DATABASE ${this.quoteIdentifier(alias)}`)
      .run();
    this.attachedPaths.delete(alias);
    this.onAttachedChange();
  }

  /** After a run: an `ATTACH` or `DETACH` in it on the shared handle is for the other handles too. */
  passOnAttached(): void {
    if (this.db?.open && attachedList(this.db) !== this.knownAttached) this.onAttachedChange();
  }

  /** A detached file must not stay open, and so locked, on another handle. */
  private onAttachedChange(): void {
    this.knownAttached = attachedList(this.requireDb());
    this.closeSecondaryDbs();
    this.tabSessions.updateAttached();
  }

  // ── Secondary Handles (read-only & background) ─

  configuredBusyTimeout(): number {
    const raw = this.sqliteOptions.busyTimeout;
    return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : 5000;
  }

  closeReadOnlyDb(): void {
    if (this.readOnlyDb) this.handles.close(this.readOnlyDb);
    this.readOnlyDb = null;
  }

  closeBackgroundDb(): void {
    if (this.backgroundDb) this.handles.close(this.backgroundDb);
    this.backgroundDb = null;
  }

  closeSecondaryDbs(): void {
    this.closeReadOnlyDb();
    this.closeBackgroundDb();
  }

  /**
   * Returns true if a cached secondary handle has the exact same attached databases as the main `db`.
   */
  private isSecondaryDbInSync(secondary: Database.Database): boolean {
    if (!this.db) return false;
    try {
      const mainDbs = databaseList(this.db).filter(d => d.name !== 'main' && d.name !== 'temp');
      const secDbs = databaseList(secondary).filter(d => d.name !== 'main' && d.name !== 'temp');
      if (mainDbs.length !== secDbs.length) return false;
      for (let i = 0; i < mainDbs.length; i++) {
        if (mainDbs[i].name !== secDbs[i].name) return false;
        const mainFile = mainDbs[i].file || this.attachedPaths.get(mainDbs[i].name) || '';
        const secFile = secDbs[i].file || '';
        if (mainFile !== secFile) return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  private openSecondaryDb(
    readonly: boolean,
    purpose: 'read-only' | 'background' | 'query tab'
  ): Database.Database {
    const mainDb = this.requireDb();
    if (this.isEphemeral || this.filePath === ':memory:' || !this.filePath) {
      throw new Error(`SQLite: in-memory database does not support a secondary ${purpose} handle`);
    }

    const opts = this.sqliteOptions;
    const handle = new Database(this.filePath, {
      readonly,
      fileMustExist: true,
      timeout: this.configuredBusyTimeout()
    });
    this.handles.add(handle);
    this.handles.settleWait(handle);

    try {
      handle.pragma(`foreign_keys = ${opts.foreignKeys === false ? 'OFF' : 'ON'}`);
      if (typeof opts.cacheSize === 'number') {
        handle.pragma(`cache_size = ${Math.trunc(opts.cacheSize)}`);
      }

      for (const ext of this.loadedExtensions) {
        handle.loadExtension(ext);
      }

      const mainDbs = databaseList(mainDb).filter(d => d.name !== 'main' && d.name !== 'temp');

      for (const entry of mainDbs) {
        const filePath = entry.file || this.attachedPaths.get(entry.name);
        if (!filePath || filePath === ':memory:') {
          throw new Error(
            `Cannot run ${purpose} query: attached database "${entry.name}" is in-memory (:memory:) and cannot be attached to a secondary ${purpose} handle.`
          );
        }
        handle.prepare(`ATTACH DATABASE ? AS ${this.quoteIdentifier(entry.name)}`).run(filePath);
      }

      return handle;
    } catch (err) {
      this.handles.close(handle);
      throw err;
    }
  }

  /** Whether a second handle would open the same databases: not when one of them is only in memory. */
  private hasSecondHandle(): boolean {
    if (this.isEphemeral || !this.filePath) return false;
    const schemas = databaseList(this.requireDb());
    return schemas.every(({ name, file }) => name === 'temp' || file !== '');
  }

  /** A handle for a query tab, with the settings the connection was opened with. */
  private openTabDb(): Database.Database {
    const handle = this.openSecondaryDb(this.readOnly, 'query tab');
    const { synchronous, journalMode } = this.sqliteOptions;
    if (!this.readOnly) {
      if (synchronous) handle.pragma(`synchronous = ${synchronous.toUpperCase()}`);
      // WAL is a property of the file, the other modes are of the connection.
      if (journalMode && journalMode !== 'wal') {
        bestEffortSync(
          () => handle.pragma(`journal_mode = ${journalMode.toUpperCase()}`),
          'set the journal mode of a query tab',
          log
        );
      }
    }
    return handle;
  }

  /**
   * Lazily creates and returns a dedicated read-only handle on file-backed databases.
   * Re-applies foreign_keys, cache_size, configured extensions, and every attached database alias.
   * If any attached database is `:memory:`, throws a clear error.
   */
  getReadOnlyDb(): Database.Database {
    this.requireDb();
    if (this.readOnlyDb) {
      if (this.isSecondaryDbInSync(this.readOnlyDb)) {
        return this.readOnlyDb;
      }
      this.closeReadOnlyDb();
    }
    this.readOnlyDb = this.openSecondaryDb(true, 'read-only');
    return this.readOnlyDb;
  }

  /**
   * Lazily creates and returns a dedicated handle for background queries on file-backed databases.
   * Reuses the read-only handle when the connection itself was opened read-only.
   */
  getBackgroundDb(): Database.Database {
    if (this.readOnly) {
      return this.getReadOnlyDb();
    }
    this.requireDb();
    if (this.backgroundDb) {
      if (this.isSecondaryDbInSync(this.backgroundDb)) {
        return this.backgroundDb;
      }
      this.closeBackgroundDb();
    }
    this.backgroundDb = this.openSecondaryDb(false, 'background');
    return this.backgroundDb;
  }

  /**
   * The schema a `database` argument names: `main` for the file of the connection, which the UI calls by its file name,
   * `temp`, or an attached database, also one that a typed `ATTACH` added. Throws for any other, because the statement
   * would run on the wrong file.
   */
  schemaFor(database: string | undefined): string {
    if (!database || database === 'main') return 'main';
    const isOwnFile = database === this.dbName || database === basename(this.filePath);
    const schemas = databaseList(this.requireDb());
    const attached = schemas.find(
      ({ name }) => name !== 'main' && name.toLowerCase() === database.toLowerCase()
    );
    if (isOwnFile && attached) {
      throw new Error(
        `Both the file of this connection and an attached database are named "${database}". Attach that one under another name.`
      );
    }
    if (isOwnFile) return 'main';
    if (attached) return attached.name;
    if (database.toLowerCase() === 'temp') return 'temp';
    throw new Error(`This connection has no database "${database}". It may have been detached.`);
  }

  /** `"schema"."name"` for an object of that database. */
  qualify(database: string | undefined, name: string): string {
    return `${this.quoteIdentifier(this.schemaFor(database))}.${this.quoteIdentifier(name)}`;
  }

  // ── Internal ──────────────────────────────

  requireDb(): Database.Database {
    if (!this.db) throw new Error('SQLite: not connected. Call connect() first.');
    this.handles.settleWait(this.db);
    return this.db;
  }
}
