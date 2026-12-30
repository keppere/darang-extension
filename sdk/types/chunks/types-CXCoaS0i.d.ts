import { DialectId, ConnectionConfig, DbServerStats } from '@shared/types/connection.types';
import { QueryMode } from '@host/shared/dialects/queryExecution';
import { NativeExportRequest, NativeExportResult } from '@shared/types/export.types';
import { NativeImportRequest, NativeImportResult } from '@shared/types/import.types';
import { TableInfo, ColumnInfo, IndexInfo, ForeignKeyInfo, CheckConstraintDefinition, ExclusionConstraintDefinition, TableDefinition, PartitionedTableInfo, ViewDefinition, ObjectSaveResult, TriggerInfo, TriggerDefinition, EventInfo, EventDefinition, FunctionInfo, FunctionDefinition, SequenceInfo, EnumTypeInfo, CompositeTypeInfo, DomainInfo, RoleInfo, RoleDefinition, GrantInfo, GrantDefinition, RlsStatusInfo, RlsPolicyInfo, RlsPolicyDefinition, ExtensionInfo, AvailableExtensionInfo, TopQueryInfo, FieldInfo, QueryResult, EditabilityContext } from '@shared/types/query.types';

/** Session variables a write session may set. Nothing else can be named. */
interface WriteSessionOptions {
    sqlMode?: string;
    timeZone?: string;
    foreignKeyChecks?: boolean;
    uniqueChecks?: boolean;
    /** Seconds a statement may wait for a lock (metadata or row) before it fails instead of hanging. */
    lockWaitTimeoutSec?: number;
    /**
     * e.g. `session_replication_role = replica`, so foreign keys and user triggers do not fire for the
     * mirror's own writes. Needs superuser, `rds_superuser` or (PG15+) `GRANT SET ON PARAMETER`.
     */
    replicationRoleReplica?: boolean;
    /** e.g. `check_function_bodies`; off lets a function be created before the tables its body names. */
    checkFunctionBodies?: boolean;
    /**
     * e.g. an empty `search_path` (every name prints schema-qualified) and the output settings that change
     * what `col::text` prints, pinned, so two servers print the same text for the same value.
     */
    exactText?: boolean;
}
/** What a read snapshot session may be asked for. */
interface ReadSnapshotOptions {
    /** Seconds a statement may wait for a lock (metadata or row) before it fails instead of hanging. */
    lockWaitTimeoutSec?: number;
}
/** Per-call options of `DatabaseAdapter.query`. */
interface QueryExecOptions {
    /** The tab the statement belongs to: its transaction and session settings stay with that tab (`pinnedSessionTransactions`). */
    sessionKey?: string;
    paramTypes?: (string | undefined)[];
    /**
     * Caller-chosen id (unique per run) that `cancelQuery(queryId)` can address. An adapter records
     * it when the statement starts executing and **must forget it in a `finally`** (a stale id must
     * never reach a connection that already serves another query).
     */
    queryId?: string;
    /**
     * Deliver at most this many rows of the first result set. The adapter must stop reading at the
     * driver (cursor / stream / request) once it has `maxRows + 1` rows, deliver exactly `maxRows`,
     * and set `QueryResult.truncated`. Absent means unlimited.
     */
    maxRows?: number;
    /**
     * Never join an adapter-wide explicit transaction; run on a connection of its own. Set by callers
     * that run automatically (chart widgets, AI tool calls).
     */
    background?: boolean;
    /**
     * Run the query in a read-only transaction or read-only connection mode.
     * Engine-enforced on engines that support BEGIN READ ONLY ... ROLLBACK, and on other dialects
     * (SET SESSION TRANSACTION READ ONLY, which also refuses DDL and temporary tables, then ROLLBACK and restoring the flag),
     * embedded file engines (dedicated secondary Database handle opened readonly: true on file-backed databases;
     * PRAGMA query_only = ON serialized with an async mutex on :memory:), and search engines
     * (DSL restricted to read-only search/inspection endpoints).
     * Implies `background: true` (never joins an adapter-wide active transaction).
     */
    readOnly?: boolean;
    /**
     * True when the user has explicitly confirmed running a dangerous command (for adapters whose
     * worker guard refuses unconfirmed runs with `ECONFIRM`). Never set by automated callers.
     */
    confirmed?: boolean;
    /**
     * The statement is the text of a file: it is sent with the bytes it has there (`encodeRawBytes`) and nothing in it is rewritten.
     * Only for a dialect whose `runFileDbOps.sendsFileBytes` is set.
     */
    isFileText?: boolean;
}
/** What a server keeps with a routine beside its text. */
interface RoutineSettings {
    sqlMode?: string;
}
interface DatabaseAdapter {
    readonly dialect: DialectId;
    /** Establish a connection using the provided config + password */
    connect(config: ConnectionConfig, password: string): Promise<void>;
    getVersion?(): Promise<string>;
    /** One line the connection dialog's test shows beside "connected" (e.g. how many databases an API token reaches). */
    getConnectionNote?(): Promise<string | undefined>;
    getServerStats?(database?: string): Promise<DbServerStats>;
    /** Gracefully close all connections */
    disconnect(): Promise<void>;
    /**
     * Forcefully terminate any active queries. A query whose end the server does not confirm rejects with
     * `ESTOPUNCONFIRMED`, one that wrote something before it ended with `ESTOPPED`, and the tab then shows its message.
     */
    terminate?(): Promise<void>;
    /** Atomic online backup of the database file to `destPath` (file engines). */
    backup?(destPath: string, database?: string): Promise<void>;
    /** `ATTACH DATABASE <filePath> AS <alias>` — the alias then appears in getDatabases() (file engines). */
    attachDatabase?(alias: string, filePath: string): Promise<void>;
    /** `DETACH DATABASE <alias>` (file engines). */
    detachDatabase?(alias: string): Promise<void>;
    /** Lightweight health check */
    ping(): Promise<boolean>;
    getDatabases(): Promise<string[]>;
    getCollations(): Promise<string[]>;
    createDatabase(name: string, collation?: string): Promise<void>;
    dropDatabase(name: string): Promise<void>;
    /** Note that `name` exists now (created out-of-band, e.g. by a Run-SQL-File dump) so later
     *  `query(sql, [], name)` calls route to it. Only pool-per-database engines need it (their pool router keys
     *  on a known-databases set); other adapters don't implement it. */
    registerDatabase?(name: string): void | Promise<void>;
    editDatabase(oldName: string, newName: string, collation?: string): Promise<void>;
    getSchemas?(database: string, includeSystemSchemas?: boolean): Promise<string[]>;
    getTables(database: string, schema?: string): Promise<TableInfo[]>;
    getColumns(database: string, table: string, schema?: string): Promise<ColumnInfo[]>;
    getIndexes(database: string, table: string, schema?: string): Promise<IndexInfo[]>;
    getForeignKeys(database: string, table: string, schema?: string): Promise<ForeignKeyInfo[]>;
    getCheckConstraints?(database: string, table: string, schema?: string): Promise<CheckConstraintDefinition[]>;
    getExclusionConstraints?(database: string, table: string, schema?: string): Promise<ExclusionConstraintDefinition[]>;
    createTable(database: string, definition: TableDefinition, schema?: string): Promise<void>;
    dropTable(database: string, table: string, schema?: string): Promise<void>;
    editTable(database: string, oldName: string, definition: TableDefinition, schema?: string): Promise<void>;
    getPartitionInfo?(database: string, table: string, schema?: string): Promise<PartitionedTableInfo>;
    createTablePartition?(database: string, parentTable: string, partitionName: string, forValuesClause: string, schema?: string): Promise<void>;
    dropTablePartition?(database: string, parentTable: string, partitionName: string, schema?: string): Promise<void>;
    getView(database: string, viewName: string, schema?: string): Promise<ViewDefinition>;
    /** `originalName` is the view this save edits; a dialect that can renames it when `definition.name` is another. */
    createOrReplaceView(database: string, definition: ViewDefinition, schema?: string, originalName?: string): Promise<ObjectSaveResult | void>;
    dropView(database: string, viewName: string, schema?: string): Promise<void>;
    getMaterializedView?(database: string, viewName: string, schema?: string): Promise<ViewDefinition>;
    createMaterializedView?(database: string, definition: ViewDefinition, schema?: string): Promise<void>;
    refreshMaterializedView?(database: string, viewName: string, schema?: string, concurrently?: boolean): Promise<void>;
    dropMaterializedView?(database: string, viewName: string, schema?: string): Promise<void>;
    renameMaterializedView?(database: string, oldName: string, newName: string, schema?: string): Promise<void>;
    getTriggers(database: string, schema?: string): Promise<TriggerInfo[]>;
    /** `table`: which one of several of that name, where a name is a trigger's only on its table. */
    getTrigger(database: string, triggerName: string, schema?: string, table?: string): Promise<TriggerDefinition>;
    createTrigger(database: string, definition: TriggerDefinition, schema?: string): Promise<void>;
    dropTrigger(database: string, triggerName: string, schema?: string, table?: string): Promise<void>;
    /** SQL Server: ENABLE / DISABLE TRIGGER. Optional: only dialects with a disabled-trigger state implement it. */
    setTriggerEnabled?(database: string, triggerName: string, enabled: boolean, schema?: string): Promise<void>;
    /** `oldTable`: the table the trigger was on before the edit, for the same reason as `getTrigger`'s `table`. */
    updateTrigger(database: string, oldName: string, definition: TriggerDefinition, schema?: string, oldTable?: string): Promise<void>;
    getEvents(database: string): Promise<EventInfo[]>;
    getEvent(database: string, eventName: string): Promise<EventDefinition>;
    /** Saves the event `originalName`, or makes a new one without it, whose name must be free. */
    createEvent(database: string, definition: EventDefinition, originalName?: string): Promise<void>;
    dropEvent(database: string, eventName: string): Promise<void>;
    getEventSchedulerStatus?(): Promise<'ON' | 'OFF' | 'DISABLED'>;
    setEventSchedulerStatus?(status: 'ON' | 'OFF'): Promise<void>;
    getFunctions?(database: string, schema?: string): Promise<FunctionInfo[]>;
    getFunction?(database: string, funcName: string, schema?: string, argTypes?: string): Promise<FunctionDefinition>;
    /** `originalName` is the function this save edits, left out for a new one. A dialect with overloads ignores it: there another
     *  name in the DDL is another function. */
    createOrReplaceFunction?(database: string, definition: string, schema?: string, originalName?: string, settings?: RoutineSettings): Promise<ObjectSaveResult | void>;
    /** Drop a single function. Non-overloadable routines need no signature;
     *  Postgres drops routines from the tree via a raw regprocedure query instead. */
    dropFunction?(database: string, funcName: string, schema?: string): Promise<void>;
    getSequences?(database: string, schema?: string): Promise<SequenceInfo[]>;
    /** Write a table, query or whole database using the engine's own native file export (`COPY … TO` / `EXPORT DATABASE`). */
    exportNative?(req: NativeExportRequest): Promise<NativeExportResult>;
    /** Create a table from, or append, a CSV / Parquet / JSON file the engine reads itself. */
    importNative?(req: NativeImportRequest): Promise<NativeImportResult>;
    getProcedures?(database: string, schema?: string): Promise<FunctionInfo[]>;
    getProcedure?(database: string, procName: string, schema?: string, argTypes?: string): Promise<FunctionDefinition>;
    /** Save a stored procedure from its full DDL, `originalName` as for a function. Server dialects with mutable procedures only —
     *  Postgres procedures go through the generic query path in ProcedureEditor. */
    createOrReplaceProcedure?(database: string, definition: string, schema?: string, originalName?: string, settings?: RoutineSettings): Promise<ObjectSaveResult | void>;
    dropProcedure?(database: string, procName: string, schema?: string): Promise<void>;
    getEnumTypes?(database: string, schema?: string): Promise<EnumTypeInfo[]>;
    createEnumType?(database: string, name: string, values: string[], schema?: string): Promise<void>;
    addEnumValue?(database: string, name: string, value: string, schema?: string): Promise<void>;
    renameEnumValue?(database: string, name: string, oldValue: string, newValue: string, schema?: string): Promise<void>;
    renameEnumType?(database: string, oldName: string, newName: string, schema?: string): Promise<void>;
    dropEnumType?(database: string, name: string, schema?: string): Promise<void>;
    getCompositeTypes?(database: string, schema?: string): Promise<CompositeTypeInfo[]>;
    getDomains?(database: string, schema?: string): Promise<DomainInfo[]>;
    getRoles?(): Promise<RoleInfo[]>;
    createRole?(definition: RoleDefinition): Promise<void>;
    editRole?(name: string, definition: RoleDefinition): Promise<void>;
    dropRole?(name: string): Promise<void>;
    getRoleGrants?(database: string, role: string): Promise<GrantInfo[]>;
    grant?(database: string, definition: GrantDefinition): Promise<void>;
    revoke?(database: string, definition: GrantDefinition): Promise<void>;
    getRlsStatus?(database: string, table: string, schema?: string): Promise<RlsStatusInfo>;
    setRlsEnabled?(database: string, table: string, enabled: boolean, forced: boolean, schema?: string): Promise<void>;
    getPolicies?(database: string, table: string, schema?: string): Promise<RlsPolicyInfo[]>;
    createPolicy?(database: string, table: string, definition: RlsPolicyDefinition, schema?: string): Promise<void>;
    dropPolicy?(database: string, table: string, name: string, schema?: string): Promise<void>;
    getExtensions?(database: string): Promise<ExtensionInfo[]>;
    getAvailableExtensions?(database: string): Promise<AvailableExtensionInfo[]>;
    createExtension?(database: string, name: string, schema?: string): Promise<void>;
    dropExtension?(database: string, name: string): Promise<void>;
    isPgStatStatementsAvailable?(database: string): Promise<boolean>;
    getTopQueries?(database: string, orderBy: 'total_time' | 'mean_time' | 'calls', limit: number): Promise<TopQueryInfo[]>;
    /**
     * Returns PK column names for a given table from information_schema.
     * Used to determine row identity for UPDATE statements.
     */
    getPrimaryKeys(database: string, table: string, schema?: string): Promise<string[]>;
    /**
     * The rows of `query` leave out the fields a record lacks (`FieldInfo.sparse`), so `onFields` must be read before them.
     * Without this a result in a tab gets no `onFields`, whose fields may cost a query of their own.
     */
    readonly hasSparseRows?: boolean;
    query<T = Record<string, unknown>>(sql: string, params?: unknown[], database?: string, onRowBatch?: (rows: T[], set?: number) => void, onFields?: (fields: FieldInfo[], set?: number) => void, mode?: QueryMode, targetIndex?: string, opts?: QueryExecOptions): Promise<QueryResult<T>>;
    /**
     * Cancel the one running query that was started with `opts.queryId === queryId`, and nothing
     * else on this connection (unlike `terminate()`, which cancels everything). Resolves `true`
     * when a running query was found and a cancel was issued, `false` when the id is unknown or the
     * query already finished. Never rejects for an unknown id. The cancelled `query()` rejects with
     * an error whose `code` is `'ECANCEL'`.
     */
    cancelQuery?(queryId: string): Promise<boolean>;
    /** End the session of a tab and roll back its open transaction. */
    releaseSession?(sessionKey: string): Promise<void>;
    /** Commit or roll back the open transaction of a tab. Rejects when it could not be committed. */
    resolveSessionTransaction?(sessionKey: string, commit: boolean): Promise<void>;
    /** Retrieve estimated or actual query execution plan (SQL Server). */
    getQueryPlan?(sql: string, params: unknown[] | undefined, database: string | undefined, mode: 'estimated' | 'actual', sessionKey: string, paramTypes?: (string | undefined)[], queryId?: string): Promise<QueryResult>;
    /**
     * Execute a single-row UPDATE statement.
     * All identifiers are properly quoted to prevent injection.
     * @param database  - the schema/database owning the table
     * @param table     - the original (unaliased) table name
     * @param pkValues  - map of PK column name → current value for the WHERE clause
     * @param columnValues - map of column name → new value to set
     */
    updateRow(database: string, table: string, pkValues: Record<string, unknown>, columnValues: Record<string, unknown>, 
    /** For a document engine: the version the document was read at, and what the changed columns held then. */
    options?: {
        seqNo?: number;
        primaryTerm?: number;
        originalValues?: Record<string, unknown>;
    }): Promise<{
        affectedRows: number;
        seqNo?: number;
        primaryTerm?: number;
    }>;
    /**
     * Execute a single-row DELETE by primary key.
     * @param database  - the schema/database owning the table
     * @param table     - the original (unaliased) table name
     * @param pkValues  - map of PK column name → current value for the WHERE clause
     */
    deleteRow(database: string, table: string, pkValues: Record<string, unknown>, options?: {
        seqNo?: number;
        primaryTerm?: number;
    }): Promise<{
        affectedRows: number;
    }>;
    /**
     * Insert a new row with the given column→value map.
     * Columns absent from the map are omitted from the INSERT, letting the DB apply defaults.
     * @param database      - the schema/database owning the table
     * @param table         - the original (unaliased) table name
     * @param columnValues  - map of column name → value (null = SQL NULL)
     */
    insertRow(database: string, table: string, columnValues: Record<string, unknown>): Promise<{
        affectedRows: number;
        /** The key the server generated. Never a guess: the grid edits and deletes the new row by it. */
        insertId?: number | string;
        /** The row as the server stored it, by column name, when the insert returns it. */
        row?: Record<string, unknown>;
    }>;
    /**
     * Opens a transaction. `database` pins the transaction's connection to that physical
     * database (and, for `db::schema`, its search_path) — required when the work spans a
     * database other than the connection's default, e.g. a connection-to-connection transfer.
     */
    beginTransaction(database?: string): Promise<void>;
    commit(): Promise<void>;
    rollback(): Promise<void>;
    /** Consistent read-only snapshot for export dumps */
    beginReadSnapshot?(database: string, options?: ReadSnapshotOptions): Promise<{
        snapshotId: string;
        warnings: string[];
        nonSnapshotTables: {
            name: string;
            engine: string;
        }[];
    }>;
    querySnapshot?<T = Record<string, unknown>>(snapshotId: string, sql: string, params?: unknown[]): Promise<QueryResult<T>>;
    endReadSnapshot?(snapshotId: string): Promise<void>;
    /**
     * A private connection for writes that must not share the adapter-wide transaction (database mirror).
     * `queryWriteSession` runs SQL as given; `START TRANSACTION` / `COMMIT` are plain SQL on it.
     */
    beginWriteSession?(database: string, options?: WriteSessionOptions): Promise<{
        sessionId: string;
    }>;
    queryWriteSession?<T = Record<string, unknown>>(sessionId: string, sql: string, params?: unknown[]): Promise<QueryResult<T>>;
    endWriteSession?(sessionId: string): Promise<void>;
    /** Interrupts an in-flight query on a snapshot or write session. */
    cancelSessionQuery?(sessionId: string): Promise<void>;
    /** Wraps identifier in dialect-correct quoting: `name` vs "name" */
    quoteIdentifier(name: string): string;
    /** Returns human-readable type hints for the Monaco autocomplete */
    getTypeKeywords(): string[];
    /** Returns default schema for the authenticated user/connection (e.g. SCHEMA_NAME() in SQL Server). */
    getDefaultSchema?(): Promise<string | undefined>;
}
/** Adapter shape used inside `worker.ts` (includes optional grid-editability helper). */
type WorkerAdapter = DatabaseAdapter & {
    buildEditabilityContext?(fields: FieldInfo[], databaseContext?: string, sql?: string): Promise<EditabilityContext>;
};

export type { DatabaseAdapter as D, QueryExecOptions as Q, ReadSnapshotOptions as R, WorkerAdapter as W, WriteSessionOptions as a };
