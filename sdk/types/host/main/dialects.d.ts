import { DialectId, ConnectionConfig } from '@shared/types/connection.types';
import { DialectJobTable } from '@host/shared/dialects';
import { D as DatabaseAdapter } from '../../chunks/types-CXCoaS0i.js';
import { ExportCapabilities } from '@host/shared/dialects/export';
import { ColumnInfo, EventDefinition, QueryResult } from '@shared/types/query.types';
import { BackupDialect } from './backup.js';
import '@host/shared/dialects/queryExecution';
import '@shared/types/export.types';
import '@shared/types/import.types';
import '@shared/types/backup.types';

interface GroupedForeignKey {
    name: string;
    columns: string[];
    refSchema: string;
    refTable: string;
    refColumns: string[];
    onUpdate: string;
    onDelete: string;
    isDisabled?: boolean;
    isNotTrusted?: boolean;
    isMatchFull?: boolean;
    attributes?: string;
}
/** Stable map key for a (schema, table) pair — schema is '' on dialects without schemas. */
declare function fkKey(schema: string, table: string): string;
/**
 * Orders tables so a referenced table comes before the table that references it (depth-first
 * post-order). FK cycles are broken arbitrarily — deferred FK creation / disabled FK checks
 * cover the rest. `deps` maps each table's `fkKey` to the set of `fkKey`s it depends on;
 * dependencies not present in `tables` are ignored.
 */
declare function topoSortTables<T extends {
    schema: string;
    name: string;
}>(tables: T[], deps: Map<string, Set<string>>): T[];
declare function formatSqlValue(val: unknown, dialect?: DialectId, columnType?: string): string;
/**
 * Calculates row chunk size for multi-row INSERT statements.
 * Respects SQL Server's hard 1000-row limit and driver bind-parameter capacity.
 */
declare function calculateInsertChunkSize(columnsCount: number, maxBindParameters?: number, maxRowsPerInsert?: number): number;
declare function escapeCsvCell(val: unknown, delimiter: string): string;
/**
 * Strips trailing `GO` batch separator (and any trailing comments/whitespace) from a T-SQL batch statement.
 */
declare function stripGo(sql: string): string;

/** A schema-qualified object. `schema` is '' on dialects without schemas. */
interface ExportObjectRef {
    schema: string;
    name: string;
    /** Of a trigger: the table it is on, without which its name may not say which one it is. */
    table?: string;
}
interface ExportView extends ExportObjectRef {
    kind: 'view' | 'materialized_view';
}
interface ExportRoutine extends ExportObjectRef {
    language: string;
    returnType: string;
    argTypes: string;
    definition?: string;
    /** The SQL mode the routine was made under. */
    sqlMode?: string;
}
interface ExportSequence extends ExportObjectRef {
    dataType?: string;
}

type ForeignKeyLoadGuard = NonNullable<ExportCapabilities['foreignKeyLoadGuard']>;
type WarnFn = (context: string, err: unknown) => void;
/**
 * Builds `CREATE TABLE` (plus indexes and comments) for one table, read from the source.
 * `exportedSequences` (`schema.name`) are the sequences the export creates ahead of its tables.
 */
type TableDdlBuilder = (source: DatabaseAdapter, database: string, table: string, schema: string, exportedSequences?: ReadonlySet<string>) => Promise<string>;
/** A statement that moves a sequence to its source position, for a live target and for a dump. */
interface SequencePositionStatement {
    sql: string;
    params: unknown[];
    fileSql: string;
}
/** How a SQL dump batches its INSERTs. */
interface FileInsertStyle {
    /** Rows per multi-row INSERT for a table of `columnCount` columns. */
    maxBatchRows(columnCount: number): number;
    /** Written after a multi-row INSERT. */
    batchSeparator: string;
    /** Written after a single-row INSERT (`maxInsertSize: 0`). */
    singleRowTerminator: string;
    /** Wrap the rows of a table with an identity column in `SET IDENTITY_INSERT … ON/OFF`. */
    identityInsert: boolean;
}
/**
 * Everything the export pipeline does differently per dialect. One object per dialect in
 * `registry.ts`; the steps and sinks read it instead of comparing dialect names. The side the steps
 * read it from is explicit: `ctx.source.strategy` for reading the source catalog, `sink.out.strategy`
 * for the dialect the output is written in (the source dialect for a dump, the target for a live
 * transfer).
 */
interface ExportDialectStrategy {
    /** Tell a MariaDB server apart (sequences, collations, view sort). */
    detectMariaDB?(adapter: DatabaseAdapter, connectionId: string): Promise<boolean>;
    /** Read the source through a consistent snapshot session (`beginReadSnapshot`). */
    usesReadSnapshot: boolean;
    /** Which selected views are materialized (`schema.name` → kind). */
    selectedViewKinds?(adapter: DatabaseAdapter, database: string, schemas: Set<string>): Promise<Map<string, ExportView['kind']>>;
    /** SQL Server: system-versioned tables and their history tables (`fkKey`s). */
    systemVersionedTables?(adapter: DatabaseAdapter, database: string): Promise<{
        versioned: string[];
        history: Set<string>;
    }>;
    /** Partition → parent edges, so a parent is created before its partitions. */
    partitionEdges?(adapter: DatabaseAdapter, database: string): Promise<{
        child: ExportObjectRef;
        parent: ExportObjectRef;
    }[]>;
    /** Every partitioned table with each of its partitions (or none). */
    partitionedTables?(adapter: DatabaseAdapter, database: string): Promise<{
        parent: ExportObjectRef;
        child: ExportObjectRef | null;
    }[]>;
    /** SQL Server: Azure SQL Database has no CREATE/DROP DATABASE from a user database. */
    isAzureSqlDatabase?(adapter: DatabaseAdapter): Promise<boolean>;
    /**
     * The `foreignKeyLoadGuard` of a live transfer that has to be outside its transaction, or null when the target needs
     * none. A dialect without this has its guard inside.
     */
    liveForeignKeyGuard?(target: DatabaseAdapter, database: string): Promise<ForeignKeyLoadGuard | null | undefined>;
    /** Run the live transfer inside one target transaction (unless the target's transaction buffer does not cover query()). */
    liveTransaction: boolean;
    /** How each fallible live step is isolated inside that transaction. */
    stepIsolation: 'savepoint' | 'save-transaction' | 'none';
    /** SQL Server: say why COMMIT failed when the transaction was already rolled back. */
    explainFailedCommit?(err: unknown, warnings: string[]): Error | undefined;
    /**
     * After a live transfer: which of the views, triggers, routines and events just copied cannot be used on the target,
     * one sentence for each reason. A failure of the check is ignored.
     */
    liveTransferNotes?(target: DatabaseAdapter, database: string, copied: ReadonlySet<string>): Promise<string[]>;
    /** The target's `max_allowed_packet`, which caps the INSERT byte budget. */
    maxAllowedPacket?(adapter: DatabaseAdapter, database: string): Promise<number | undefined>;
    /** The collations a target server knows. */
    loadCollations?(adapter: DatabaseAdapter): Promise<Set<string>>;
    /** A MariaDB table's DDL with the collations the target lacks swapped for the closest it has. */
    adaptMariaDbTableDdl?(ddl: string, isKnownCollation: (collation: string) => boolean): {
        ddl: string;
        replaced: Array<{
            from: string;
            to: string;
        }>;
    };
    /** Written after a dump statement that ends a batch (SQL Server `GO`). */
    batchTerminator: string;
    /** The DDL this dialect generates carries `GO` lines a live connection cannot run. */
    usesGoBatches: boolean;
    /** `DROP/CREATE DATABASE` and `USE` lines at the top of a dump (dialects with SQL-creatable databases). */
    databaseDdl?(database: string, options: {
        drop: boolean;
        create: boolean;
    }): string;
    dropEventSql(name: string): string;
    dropTriggerSql(source: DatabaseAdapter, database: string, trigger: ExportObjectRef): Promise<string | undefined>;
    dropViewSql(view: ExportView): string;
    /** A live transfer drops views with SQL (`… CASCADE`) instead of `adapter.dropView`. */
    liveDropViewSql?(view: ExportView, quote: (name: string) => string): string;
    dropTableSql(quote: (name: string) => string, table: ExportObjectRef): string;
    /** SQL Server: drop the exported FKs first, then the tables in reverse order. */
    dropsTablesInReverse: boolean;
    /** `ALTER TABLE … DROP CONSTRAINT IF EXISTS` for one FK (dialects with deferred FKs). */
    dropForeignKeySql?(table: ExportObjectRef, fk: GroupedForeignKey): string;
    dropRoutineSql(routine: ExportRoutine): string;
    dropSequenceSql(sequence: ExportSequence, isMariaDB: boolean): string | undefined;
    /** Schemas that exist on every server and are never created. */
    isBuiltInSchema(schema: string): boolean;
    createSchemaSql(schema: string): string;
    /** SQL Server dumps put a blank line after every schema, others one after the list. */
    blankLineAfterEachSchema: boolean;
    /**
     * The statements that install the extensions the source database has (and the schemas they live in),
     * run before the types and tables that may need them (an `EXCLUDE USING gist` on text needs `btree_gist`, UAT A-7).
     */
    extensionsSql?(adapter: DatabaseAdapter, database: string): Promise<string[]>;
    /** Enums, composites and domains. */
    customTypes?(adapter: DatabaseAdapter, database: string): Promise<ExportCustomType[]>;
    /** A materialized view's full DDL for a dump: `CREATE MATERIALIZED VIEW … WITH NO DATA` plus its indexes. */
    materializedViewDdl?(adapter: DatabaseAdapter, database: string, view: {
        schema: string;
        name: string;
    }): Promise<string>;
    /** The statement that fills a materialized view a dump created empty; required with `materializedViewDdl`. */
    refreshMaterializedViewSql?(view: {
        schema: string;
        name: string;
    }): string;
    /** The `CREATE INDEX` statements of a materialized view, replayed after it is created on a live target. */
    materializedViewIndexSql?(adapter: DatabaseAdapter, database: string, view: {
        schema: string;
        name: string;
    }): Promise<string[]>;
    /** Only a MariaDB server has sequences. */
    sequencesNeedMariaDB: boolean;
    /** `CREATE SEQUENCE`; `fileSql` when a dump writes it differently. */
    sequenceDdl(source: DatabaseAdapter, database: string, sequence: ExportSequence): Promise<{
        sql: string;
        fileSql?: string;
    }>;
    /** A dump that cannot read a sequence's DDL warns and goes on (instead of failing). */
    warnsOnSequenceDdlFailure: boolean;
    /** SQL Server: `CREATE SEQUENCE` already starts at the source position (no "set value" step). */
    sequenceDdlCarriesPosition: boolean;
    sequencePosition(source: DatabaseAdapter, database: string, sequence: ExportSequence): Promise<SequencePositionStatement | undefined>;
    /** FKs are left out of `CREATE TABLE` and added after every table and its rows. */
    deferredForeignKeys: boolean;
    /**
     * Rows without their tables: turns off a key of a target that has it already, and on again, for keys whose rows cannot
     * come after the ones they point at. Left out by a dialect whose `foreignKeyLoadGuard` does that for all of them.
     */
    suspendForeignKey?(table: ExportObjectRef, fk: GroupedForeignKey): {
        suspend: string;
        /** Without one the key was dropped, and is added again. */ resume?: string;
    } | undefined;
    /** Constraints that `tableDdl` leaves out since the rows of the table may break them (a check that is `NOT VALID`). */
    constraintsAfterRowsSql?(source: DatabaseAdapter, database: string, table: ExportObjectRef): Promise<string[]>;
    /** `setval` statements that move identity sequences past the loaded rows. */
    identityResetSql?(source: DatabaseAdapter, database: string, table: ExportObjectRef): Promise<string[]>;
    tableDdl: Partial<Record<DialectId, TableDdlBuilder>>;
    /** Columns of this type cannot be written (SQL Server `rowversion`). */
    isUninsertableType?(type: string): boolean;
    fileInserts: FileInsertStyle;
    /** SQL Server: live INSERTs carry literal values in batches (bound parameters elsewhere). */
    liveInsertsAsLiterals: boolean;
    /** What an INSERT has between its columns and `VALUES`, so that these columns take the values of the source. */
    insertOverride?(columns: ColumnInfo[]): string;
    sortRoutines?(source: DatabaseAdapter, database: string, routines: ExportRoutine[]): Promise<ExportRoutine[]>;
    /** A routine definition (trimmed, definer already stripped) as dump text. */
    routineFileText(definition: string, routine: ExportRoutine): string;
    createRoutineLive(target: DatabaseAdapter, database: string, routine: ExportRoutine, definition: string): Promise<void>;
    sortViews?(source: DatabaseAdapter, database: string, views: ExportView[], warn: WarnFn, isMariaDB: boolean): Promise<ExportView[]>;
    viewDdl(source: DatabaseAdapter, database: string, view: ExportObjectRef): Promise<string>;
    /** A live transfer runs the generated view/trigger DDL instead of the adapter methods. */
    liveObjectsUseDdl: boolean;
    /** Undefined for a trigger that comes with another object. */
    triggerDdl(source: DatabaseAdapter, database: string, trigger: ExportObjectRef): Promise<string | undefined>;
    /** The statement after `triggerDdl` for a trigger that does not fire as a new one does, such as a disabled one. */
    triggerStateSql?(source: DatabaseAdapter, database: string, trigger: ExportObjectRef): Promise<string | undefined>;
    /** `CREATE EVENT` text for a dump, for dialects with scheduled events (`schemaCaps.entities.events`). */
    eventDdl?(event: EventDefinition): string;
    /**
     * Removes the account clause (`DEFINER = …`) from routine, view, trigger and event DDL when the user asks for
     * portable output. Dialects whose DDL names no definer leave it out and the text is kept as it is.
     */
    stripDefiner?(ddl: string): string;
}
/** A user-defined type (enum, composite, domain) with the statements that create and drop it. */
interface ExportCustomType {
    schema: string;
    name: string;
    createSql: string;
    dropSql: string;
}

interface StreamTableRowsOptions {
    supportsSchemas: boolean;
    numberedParams: boolean;
    /** A function lets the caller adapt the size between pages (rows vary in width). */
    pageSize: number | (() => number);
    format?: 'sql' | 'csv' | 'json' | 'connection';
    onNoKey?: () => void;
    /**
     * Also select every date/time column as text and hand that back instead of the
     * driver's JavaScript Date. A Date has the machine's time zone baked in (a `date` came out a day
     * early east of UTC, a `timestamp` hours off) and holds milliseconds, not microseconds.
     */
    temporalAsText?: boolean;
    /** Cooperative cancellation checked before starting and before every row page query. */
    signal?: AbortSignal;
}
interface ExportSelectContext {
    adapter: DatabaseAdapter;
    database: string;
    schema: string;
    tableName: string;
    keyCols: string[];
    quote: (identifier: string) => string;
    format: NonNullable<StreamTableRowsOptions['format']>;
    temporalAsText: boolean;
}
/** What to read a table with, and how to turn the rows back into the values the export writes. */
interface ExportSelectPlan {
    select: string;
    /** Column types of the key columns, when the keyset predicate must cast the cursor. */
    keyTypes?: Record<string, string>;
    formatRows: (rows: Record<string, unknown>[]) => Record<string, unknown>[];
    /**
     * The engine pages a single `SELECT` itself (a server-side cursor the adapter follows), and cannot order
     * or compare on the table's key. The table is read in one query and handed back in page-sized slices.
     */
    pagedByDriver?: boolean;
}
type ExportSelectStrategy = (context: ExportSelectContext) => Promise<ExportSelectPlan>;

/** What running a file's database-level statements (`DROP`/`CREATE DATABASE`, `USE`) means for one dialect. */
interface RunFileDbOps {
    /**
     * A database that is always present and is never itself the target of a dump's DROP/CREATE, so
     * `CREATE DATABASE`/`DROP DATABASE` statements have somewhere safe to connect. Undefined for the
     * dialects where no such statement reaches here (file engines: see export gating).
     */
    adminDatabase: string | undefined;
    /** `DROP DATABASE`: an adapter that closes its own pools first, or the statement itself on the admin database. */
    dropDatabase(adapter: DatabaseAdapter, stmt: string, name: string): Promise<void>;
    /** Tells the adapter's pool router about a database the file just created. */
    afterCreateDatabase(adapter: DatabaseAdapter, name: string): Promise<void>;
    /**
     * Whether `USE` is sent to the server. SQL Server routes every statement to the pool of the database it
     * targets, so the file only needs to remember where it is: running `USE` as well would change the context of
     * whichever pooled connection happened to take it, and that connection would then serve the next statement for
     * the OLD database.
     */
    sendsUse: boolean;
    /**
     * The server ends an open transaction before `CREATE DATABASE` and `DROP DATABASE`. They run on another connection than the
     * file, where they would wait for the locks of that transaction for ever, so the file's session ends it first.
     */
    databaseStatementsCommit?: boolean;
    /**
     * The adapter sends a statement of a file with its own bytes (`QueryExecOptions.isFileText`). Without it, a file with bytes
     * that are no UTF-8 is refused before its first statement.
     */
    sendsFileBytes?: boolean;
    /** For a dialect where a session can make the backslash of a text a plain character. It decides where the text ends. */
    backslashRule?: {
        /** Names the setting: a statement that sets something and has this in it may change the rule. */
        setting: RegExp;
        /** Whether it is a plain character now, in the session of the file. */
        isPlainCharacter(adapter: DatabaseAdapter, sessionKey: string): Promise<boolean>;
    };
}

/** How the assistant reads a dialect that has no SQL. Reads also need the core's `readOnlyGuard`. */
interface DialectReads {
    /** What one read is, as the model is told it: "one … command, such as …". */
    statement: string;
    /**
     * Why the assistant may not run a query the guard allows, or undefined. For a read that waits (nobody may be
     * there to stop it) and for one a person would be asked to confirm.
     */
    refuse?: (query: string) => string | undefined;
    /**
     * The results of `query` as the model may see them, one for each it got. Mask the values that are the server's
     * own credentials here, whatever the data policy: they are not the user's rows. Records that a reply wraps in one
     * cell become rows, so that a cut is counted and shown.
     */
    results?: (query: string, results: QueryResult[]) => QueryResult[];
    /**
     * A query that reads about `limit` records of `name`. `name` can come from the model, so the pack must quote it:
     * the result has to stay one read of that name whatever the text holds.
     */
    sample?: (name: string, limit: number) => string;
    /** What `sample_rows` takes when it is not a listed table ("a key pattern such as user:*"). Unset: only listed tables. */
    sampleTarget?: string;
}
interface DialectProfile {
    label: string;
    rules: string[];
    reads?: DialectReads;
}

/**
 * Estimates byte size of a row object for statement budget chunking.
 */
declare function estimateRowBytes(row: Record<string, unknown>): number;
/**
 * Splits rows into chunks honouring both maxRows and byteBudget.
 * A single row exceeding byteBudget is placed in its own single-row chunk.
 */
declare function chunkRowsByByteBudget<T>(rows: T[], estimateBytes: (row: T) => number, maxRows: number, byteBudget: number): T[][];

/** `"name"` with embedded quotes doubled (ANSI). */
declare const quoteDouble: (name: string) => string;
/** `` `name` `` with embedded backticks doubled. */
declare const quoteBacktick: (name: string) => string;
/** `[name]` with embedded brackets doubled (SQL Server). */
declare const quoteBracket: (name: string) => string;
/** How the export identifies a sequence across the plan and the strategies. */
declare function sequenceKey(schema: string, name: string): string;
/** Matches a definition that creates a procedure (after leading comments). */
declare const CREATE_PROCEDURE_RE: RegExp;
/**
 * What a dialect does when it has no quirk of its own. These are the "else" branches of the
 * exporter: ANSI-style SQL for schemas, sequences and routines, plain ANSI text (double-quoted
 * names) for triggers, views and events. Each dialect pack spreads this and overrides what differs.
 */
declare const commonStrategy: ExportDialectStrategy;

declare const selectAllExportRows: ExportSelectStrategy;

declare const defaultRunFileDbOps: RunFileDbOps;

interface DialectMain {
    readonly exportDialect: ExportDialectStrategy;
    readonly exportSelect: ExportSelectStrategy;
    readonly runFileDbOps: RunFileDbOps;
    readonly aiProfile: DialectProfile;
    /** Database backup (a mirror between two servers of this engine), for the dialects that support it. */
    readonly backup?: BackupDialect;
    readonly validateBeforeTest?: (config: ConnectionConfig, fileExists: (path: string) => boolean) => void;
    /** Imports and exports in the pack's own formats. They run in the job worker (`ctx.dialects.startJob`). */
    readonly jobs?: DialectJobTable;
}

/** The server version string a connection reported when it connected, or undefined while it is not connected. */
declare function connectionServerVersion(connectionId: string): string | undefined;

export { CREATE_PROCEDURE_RE, DatabaseAdapter, calculateInsertChunkSize, chunkRowsByByteBudget, commonStrategy as commonExportStrategy, connectionServerVersion, defaultRunFileDbOps, escapeCsvCell, estimateRowBytes, fkKey, formatSqlValue, quoteBacktick, quoteBracket, quoteDouble, selectAllExportRows, sequenceKey, stripGo, topoSortTables };
export type { DialectMain, DialectProfile, ExportCustomType, ExportDialectStrategy, ExportObjectRef, ExportRoutine, ExportSelectContext, ExportSelectPlan, ExportSelectStrategy, ExportSequence, ExportView, FileInsertStyle, RunFileDbOps, SequencePositionStatement, TableDdlBuilder, WarnFn };
