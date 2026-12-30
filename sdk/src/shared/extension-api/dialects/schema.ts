/**
 * Per-dialect description of which container grouping and object types this dialect
 * exposes in the explorer tree. Replaces scattered `dialect === 'x'` checks in
 * buildDbTreeRows.ts and useDatabaseTreeContextMenu.tsx with one object each reads.
 */
export interface SchemaCapabilities {
  /** Whether this dialect groups objects under named schemas (Postgres) rather than flat
   *  under the database (everyone else today). Decides whether the tree flattens schema
   *  rows or flat folders directly under the database. */
  supportsSchemas: boolean;
  /** Schema used when none is specified (e.g. Postgres's "public"). Null when supportsSchemas is false. */
  defaultSchemaName: string | null;
  /** True for a schema that ships with the server and should stay hidden unless the user
   *  opts in via "Show System Schemas". Always false when supportsSchemas is false. */
  isSystemSchema(name: string): boolean;
  /** Whether this dialect models relational schemas with foreign key relationships (ERD). */
  supportsRelations: boolean;
  /** Whether the dialect encodes schema into the database identifier for DML operations as `${database}::${schema}` (catalog+schema engines). */
  compoundDmlDatabase: boolean;
  /** Whether a grid edit, insert or delete is addressed to the database a result column comes from (engines where a query on one
   *  database may read `other_db.t`) rather than to the database of the tab that ran the query. */
  dmlFollowsColumnOrigin: boolean;
  /** Whether this dialect supports attached catalogs (`ATTACH '...' AS aux`).
   *  When true, getDatabases() lists all attached catalogs, which appear as database nodes
   *  with their schemas and tables. */
  supportsAttachedCatalogs: boolean;
  /** Whether the routine editors save through the adapter (`createOrReplaceFunction` and
   *  `createOrReplaceProcedure`) and a routine is dropped through the adapter, rather than by
   *  running the DDL as a plain query. True where the DDL cannot go through the pool's
   *  single-statement path (`BEGIN…END` bodies with no `CREATE OR REPLACE`) or the adapter
   *  does the replace itself (SQL Server `CREATE OR ALTER`). */
  routineDdlViaAdapter: boolean;
  /** Language shown for a routine whose DDL names none (SQL Server: `tsql`); empty when there is no such default. */
  defaultRoutineLanguage: string;
  /** Which editor a function tab opens: the plain function editor ('standard'), the procedure
   *  editor ('procedure', SQL Server: one T-SQL routine editor for both), or a dialect pack's
   *  custom editor (`ExtensionFunctionEditors`, contributed via `DialectUi.functionEditor`). */
  functionEditor: 'standard' | 'procedure' | keyof ExtensionFunctionEditors;
  /** The one database name of a connection that has no database list to pick from (e.g. `main`),
   *  or null when the connection names its database. */
  fixedDatabaseName: string | null;
  /** Whether an ATTACH-ed database is addressed as a schema alias in SQL (file engines). False for a file
   *  that is always its own `main` (account-level databases) and for engines that attach catalogs (see `supportsAttachedCatalogs`). */
  attachedDatabasesAreSchemas: boolean;
  /** Whether the host leaves creating, editing and dropping tables and views to the pack, because its own actions for them
   *  write SQL. They can still be listed and opened. */
  managesOwnTables: boolean;
  /** Whether a trigger can be disabled and enabled without being dropped (SQL Server). */
  supportsTriggerToggle: boolean;
  /** Whether a trigger's name is unique on its table only, so a statement that drops one names the table. */
  triggerNamesPerTable: boolean;

  /** Which object types this dialect exposes — drives both which folders render under a
   *  database/schema node and which items appear in the "Create" submenu. */
  entities: {
    tables: boolean;
    views: boolean;
    materializedViews: boolean;
    triggers: boolean;
    events: boolean;
    functions: boolean;
    procedures: boolean;
    sequences: boolean;
    enumTypes: boolean;
    compositeTypes: boolean;
    domains: boolean;
    /** Cluster-wide roles & grants management (Postgres only). */
    roles: boolean;
    extensions: boolean;
  };
}

/**
 * Extension function editor identifiers, registered by dialect packs via
 * `declare module '@host/shared/dialects/schema'`. A pack that draws its own function
 * editor merges its value in and contributes the component as `DialectUi.functionEditor`.
 */
export interface ExtensionFunctionEditors {}
