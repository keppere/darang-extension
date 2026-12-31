import type { DialectId } from '@shared/types/connection.types';

/**
 * Per-dialect description of what the database/object exporter (`electron/ipc/export.handler.ts`,
 * `electron/utils/sqlExporter.ts`) may do for a given dialect. Replaces implicit `dialect === 'x'`
 * assumptions and mid-run failures (a `getTableDDL` throw, a driver "too many parameters" error)
 * with one object each consumer reads up front.
 *
 * Distinct from `SqlSyntaxCapabilities` (how SQL *text* is written) and `SchemaCapabilities`
 * (which object types exist) — this is about the mechanics and limits of bulk export/transfer.
 */
export interface ExportCapabilities {
  /**
   * Upper bound on bind parameters in a single parameterised statement. Bulk-INSERT batches
   * during a connection-to-connection transfer are chunked so `columns × rows` never exceeds
   * this against the *target* connection.
   *
   * - Wire protocol with uint16 parameter count: 65535.
   * - Embedded file engines (`SQLITE_MAX_VARIABLE_NUMBER`): 32766 on the modern build better-sqlite3 bundles.
   * - Hosted file engines: 100 bound parameters per query (hard platform limit).
   * - Packet-bounded servers (`max_allowed_packet`): no fixed parameter cap, so a generous value.
   */
  maxBindParameters: number;

  /**
   * Upper bound on rows in a single multi-row `INSERT … VALUES` statement, regardless of parameter
   * count. SQL Server has a hard limit of 1000 rows per INSERT statement. `null` when unlimited
   * (bounded only by `maxBindParameters` and network packet size).
   */
  maxRowsPerInsert: number | null;

  /**
   * Target dialects this dialect can generate object DDL *for* via the exporter. Always
   * includes itself. A SQL dump always targets the source dialect; a live transfer whose
   * target dialect is not listed here is rejected before any work starts rather than failing
   * partway through with half the objects created.
   */
  ddlTargetDialects: DialectId[];

  /**
   * Whether this dialect has server-level databases that SQL can create/drop (and therefore
   * whether a SQL dump / live transfer may emit `CREATE DATABASE` / `DROP DATABASE` / `USE` /
   * `\c`). False for file engines — a "database" there is a file / account-level resource, and
   * `createDatabase`/`dropDatabase` throw. When false the exporter skips that DDL entirely so
   * the dump stays runnable via "Run SQL File".
   */
  supportsDatabaseCreate: boolean;

  /**
   * Dropping a database is offered although none can be created on its own (a server that makes a database with its
   * first collection). `supportsDatabaseCreate` implies it.
   */
  supportsDatabaseDrop: boolean;

  /**
   * SQL that brackets the structure+data section to relax referential-integrity enforcement
   * while objects are created and rows inserted in an order that does not respect foreign keys
   * — engines that keep FK clauses inline in `SHOW CREATE TABLE` need one. `null` when the dialect needs no
   * such guard (some self-dumps omit FK constraints and re-add them deferred; file engines
   * tolerate out-of-order inserts). `pre` is emitted first, `post` last.
   *
   * Applied to both SQL dumps and live transfers. For live transfers it's only safe because
   * the transfer now runs inside a transaction that pins one connection and guarantees `post`
   * runs on the same connection (commit + catch paths) before it returns to the pool.
   */
  foreignKeyLoadGuard: { pre: string; post: string } | null;
  /**
   * Session setup / teardown SQL statements emitted at the very start and end of dumps
   * and live transfers to guarantee UTF-8 character encoding, zero-date support, and timezone consistency.
   * Null for dialects that don't need it.
   */
  sessionPreamble: { pre: string[]; post: string[] } | null;
  /**
   * Upper bound in bytes for a single multi-row INSERT statement. Null when unlimited.
   */
  maxInsertBytes: number | null;
  /**
   * The longest statement the server runs, in bytes, when it has a fixed limit. An INSERT in a dump, or in a
   * script saved from the grid, stays under it, whatever size the user asks for. Null for a server without one.
   */
  maxStatementBytes: number | null;
  /**
   * Whether exported views, triggers, routines and events carry a `DEFINER` clause that the
   * `stripDefiner` export option can remove (so a dump loads for a user other than the original).
   */
  supportsDefinerStrip: boolean;
  /**
   * Strategy used to handle and preserve identity / auto-increment columns when rows are loaded:
   * - 'identity-insert': Target engine requires explicit session permission to insert into identity columns
   *   (e.g. T-SQL `SET IDENTITY_INSERT <tableTarget> ON/OFF`).
   * - 'sequence-reset': Target engine uses sequences for auto-increment and needs sequences advanced/reset
   *   after data rows are inserted (e.g. `SELECT setval(...)`).
   * - 'auto-increment-reset': Target engine automatically advances its auto-increment counter or resets it
   *   via `ALTER TABLE ... AUTO_INCREMENT = N`.
   * - 'none': No special identity/sequence management needed (e.g. rowid-alias engines, document engines).
   */
  identityStrategy: 'identity-insert' | 'sequence-reset' | 'auto-increment-reset' | 'none';
  /** Whether the dialect supports SQL schema & object export via the database/table Export modal. */
  supportsSchemaExport: boolean;
  /**
   * Whether the Backup app can mirror a database of this dialect to another connection
   * (`electron/services/backup/`). It needs a snapshot read
   * session, a private write session and a `BackupDialect` that can list, define, hash and write every object kind, so
   * today that applies to dialects with a full backup implementation (where supported).
   */
  supportsBackup: boolean;
  /**
   * "Import CSV / JSON" into a table (`data:import-file`) works here. Its SQL is the embedded file engine's (`?` binds,
   * `TEXT` columns, a failed row undone on its own inside the transaction), so another dialect is refused before
   * anything is created (1.6.0 UAT J-4: on a server database every row failed and the job still reported done).
   */
  supportsTabularImport: boolean;
  /**
   * The engine can write its own files: a table or query as one file, a whole database as a folder
   * (`export:native`). Absent for engines without native file export.
   */
  nativeExport?: {
    tableFormats: ('parquet' | 'csv' | 'json')[];
    databaseFormats: ('parquet' | 'csv')[];
  };
  /**
   * The engine reads a data file itself and creates or fills a table from it (`import:native`).
   * Absent for engines that import through `data:import-file`.
   */
  nativeImport?: { formats: ('csv' | 'parquet' | 'json')[] };
}

export type IdentityStrategy = ExportCapabilities['identityStrategy'];
