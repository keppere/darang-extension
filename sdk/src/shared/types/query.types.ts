// ──────────────────────────────────────────────
// Query result types
// ──────────────────────────────────────────────

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  fields: FieldInfo[];
  affectedRows?: number;
  rowCount?: number;
  insertId?: number | string;
  executionTimeMs: number;
  sql: string;
  editability?: EditabilityContext;
  /** Server-emitted NOTICE / WARNING / INFO lines for this statement (RAISE NOTICE,
   *  "… does not exist, skipping", etc.), each already prefixed with its severity. */
  messages?: string[];
  /** Additional result sets returned by multi-statement or stored procedure batches (SQL Server). */
  additionalResults?: QueryResult<T>[];
  /** Current active database on the session after batch execution (e.g. from USE statement). */
  sessionDatabase?: string;
  /** Whether a transaction is open on the session after execution. */
  openTransaction?: boolean;
  /** Query execution plans (e.g. SQL Server Showplan XML string(s)). */
  plans?: string[];
  /** The query was run with `maxRows` and more rows existed than were delivered. */
  truncated?: boolean;
}

export type TemporalKind = 'instant' | 'wallclock' | 'date' | 'time';

export interface FieldInfo {
  name: string; // aliased column name (as seen in result)
  type: string;
  nullable: boolean;
  length?: number;
  // ── Edit metadata (populated by MySQLAdapter.mapFields) ──
  orgName?: string; // original column name before aliasing
  orgTable?: string; // original table name before aliasing
  database?: string; // database owning the column
  isPrimaryKey?: boolean;
  isAutoIncrement?: boolean;
  isExpression?: boolean; // true for computed/aggregate columns (orgTable === '' or orgName === '')
  isEditable?: boolean; // computed: has a valid table + PK exists in result set
  /** True when the column has a DEFAULT: a new row leaves it unset so the database fills it in. */
  hasDefault?: boolean;
  /**
   * The DEFAULT when it is a plain literal (`'active'`, `0`, `true`), as text. A new grid row starts with it.
   * Absent when there is no default or it is an expression (`now()`, a sequence): the database fills those in.
   */
  defaultValue?: string;
  /** A generated, computed or rowversion column (or a GENERATED ALWAYS identity). The server fills it, so an INSERT must leave it out. */
  isGenerated?: boolean;
  /**
   * What a date/time column means, so the grid can decide how to display it:
   * `instant` is a point in time (timestamptz, TIMESTAMP, datetimeoffset) and follows the display zone;
   * `wallclock` has no zone (timestamp, DATETIME, datetime2) and is shown as stored; `date` / `time` never convert.
   * Absent for non-temporal columns and for dialects that do not set it (the renderer falls back to the type name).
   */
  temporal?: TemporalKind;
  /** TIMESTAMP only: the session `time_zone` the server rendered the value in (`+00:00`, `Asia/Tokyo`, `SYSTEM`'s zone). */
  sessionZone?: string;
  /** True when the column data type loses precision in runtime representation (e.g. tedious JS number/Date) */
  isLossy?: boolean;
  /** Reason why the column data is lossy */
  lossyReason?: string;
  /**
   * Values of the column have several types. The grid puts text that reads as a number, true, false or null in quotes;
   * copies and exports keep it as it is.
   */
  isMixed?: boolean;
  /**
   * How a read-only grid draws the column (set by an extension's object lists; database results leave it unset):
   * `link` is clickable text that opens something, `status` is coloured by what it says, and `age` holds an
   * ISO timestamp the grid shows as an elapsed time that keeps counting.
   */
  cellKind?: 'link' | 'status' | 'age';
  /**
   * The column is not drawn. It still counts as a field for the grid's row identity, so a primary key that is only a row's id (the
   * cluster object tables) can be one without being a column on screen.
   */
  hidden?: boolean;
  /**
   * A record may lack the field: its cell is `undefined`, drawn empty and left out of JSON, unlike a stored null. An adapter
   * that names its fields (`onFields`) before the rows may leave the key out of such a row.
   */
  sparse?: boolean;
}

// ── Editability context ───────────────────────────────────────

/** Per-table metadata about whether the table is updateable from the current result set */
export interface TableEditContext {
  database: string;
  pkColumns: string[]; // all PK columns for this table (from information_schema)
  pkInResult: boolean; // true if ALL pk columns appear in the query result
  autoIncrementColumns?: Set<string>; // PK columns that are sequence/identity backed (for insertId write-back)
  generatedColumns?: Set<string>; // VIRTUAL/STORED generated columns — never writable
  /** Set when the table is deliberately read-only (e.g. a key the client cannot reproduce exactly). */
  readOnlyReason?: string;
}

/** Attached to QueryResult to tell the renderer what's editable */
export interface EditabilityContext {
  canEdit: boolean; // true if at least one non-PK column is editable
  canInsert: boolean; // true if all PK columns are present in the result (insert/duplicate possible even when all columns are PKs)
  isJoinQuery: boolean; // true if result spans > 1 real table
  tables: Record<string, TableEditContext>; // keyed by orgTable name
}

// ── Pending edit tracking ─────────────────────────────────────

/** Represents a single unsaved cell change */
export interface CellEdit {
  /** Stringified PK values — unique row identifier */
  rowKey: string;
  /** Column alias as shown in result grid */
  field: string;
  /** Original column name (for UPDATE … SET `orgName` = ?) */
  orgName: string;
  /** Original table name (for UPDATE `orgTable` SET …) */
  orgTable: string;
  /** Database owning the table */
  database: string;
  /** PK column→value map used to build the WHERE clause */
  pkValues: Record<string, unknown>;
  originalValue: unknown;
  newValue: unknown;
  /** Transient reference to the original row object */
  _rowRef?: Record<string, unknown>;
}

/** Represents a single row to be deleted — identified solely by its PK values */
export interface RowDelete {
  /** Stringified PK values — unique row identifier */
  rowKey: string;
  /** Original (unaliased) table name */
  orgTable: string;
  /** Database owning the table */
  database: string;
  /** PK column→value map used to build the WHERE clause */
  pkValues: Record<string, unknown>;
  /** Transient reference to the original row object */
  _rowRef?: Record<string, unknown>;
}

/**
 * A pending new row that has not yet been INSERTed into the database.
 * Shown inline in the grid (green, always-editable) until the user clicks Save All.
 */
export interface PendingInsert {
  /** Temporary client-side UUID — never sent to DB */
  id: string;
  /** Original (unaliased) table name */
  orgTable: string;
  /** Database owning the table */
  database: string;
  /**
   * Current cell values keyed by the column's orgName.
   * null  → explicit SQL NULL
   * undefined → omit from INSERT (let DB use column default)
   */
  columnValues: Record<string, unknown>;
  /** Per-column validation error messages shown in the grid */
  validationErrors: Record<string, string>;
  /**
   * The visual position of this row in the result set.
   * The row is rendered between result.rows[insertAtIndex-1] and result.rows[insertAtIndex].
   */
  insertAtIndex: number;
}

export interface QueryHistoryEntry {
  id: string;
  connectionId: string;
  database?: string;
  sql: string;
  executedAt: string;
  executionTimeMs: number;
  rowCount: number;
  error?: string;
}

export interface TableInfo {
  name: string;
  type: 'table' | 'view' | 'materialized_view' | 'sequence';
  rowCount?: number;
  size?: string;
  comment?: string;
  engine?: string;
  collation?: string;
  charset?: string;
  rowFormat?: 'DEFAULT' | 'DYNAMIC' | 'FIXED' | 'COMPRESSED' | 'REDUNDANT' | 'COMPACT' | 'PAGE';
  autoIncrementStart?: string;
  /** Options of the table the editor has no field for, as SQL (`WITH SYSTEM VERSIONING`), shown with its definition. */
  tableOptions?: string;
  /** true for a declaratively partitioned parent table */
  isPartitioned?: boolean;
  /** set when this table is itself a partition — the parent's name */
  partitionParent?: string;
  /** Tables declared `WITHOUT ROWID`. */
  withoutRowid?: boolean;
  /** Tables declared `STRICT` (typed storage, engine ≥ 3.37). */
  strict?: boolean;
  /** Virtual tables: a `CREATE VIRTUAL TABLE … USING <module>` table. */
  isVirtual?: boolean;
  /** Virtual tables: the virtual-table module (`fts5`, `rtree`, …) when {@link isVirtual}. */
  virtualModule?: string;
  /** SQL Server only: temporal table type. */
  temporalType?: 'HISTORY' | 'SYSTEM_VERSIONED_TEMPORAL_TABLE' | 'HISTORY_TABLE';
  /** SQL Server only: history table name for system-versioned temporal tables. */
  historyTableName?: string;
  /** SQL Server only: whether the table is in-memory / memory-optimized. */
  isMemoryOptimized?: boolean;
  /** SQL Server only: whether the table is a ledger table (SQL Server 2022+). */
  isLedgerTable?: boolean;
}

// ── Partitioned tables ───────────────────────────────────────────────────────

export interface PartitionInfo {
  name: string;
  /** The FOR VALUES clause, e.g. "FOR VALUES FROM ('2024-01-01') TO ('2024-02-01')"
   *  (e.g. range/list bounds) or "VALUES LESS THAN (2025)" / "VALUES IN (1,2,3)". */
  bound: string;
}

export interface PartitionedTableInfo {
  isPartitioned: boolean;
  /** e.g. "RANGE (created_at)" */
  strategyDef?: string;
  partitions: PartitionInfo[];
  /** Whether individual named partitions can be added/dropped. False for hash/key
   *  HASH/KEY partitioning (which only supports ADD/COALESCE PARTITION <n>). Absent
   *  is treated as true (RANGE/LIST). */
  canAddPartition?: boolean;
}

export interface ColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
  defaultValue?: string;
  isPrimaryKey: boolean;
  isAutoIncrement: boolean;
  comment?: string;
  isUnique?: boolean;
  unsigned?: boolean;
  /** column is declared `<type>[]`. */
  isArray?: boolean;
  isGenerated?: boolean;
  /** SQL Server: a GENERATED ALWAYS AS ROW START/END column of a system-versioned table. */
  isPeriodColumn?: boolean;
  generationExpression?: string;
  generationType?: 'VIRTUAL' | 'STORED';
  /** Identity column (`GENERATED … AS IDENTITY`). Distinct from a plain
   *  SERIAL: both set `isAutoIncrement`, but only an identity column carries this. */
  identity?: 'ALWAYS' | 'BY DEFAULT';
  collation?: string;
  /** The `ON UPDATE` clause of a timestamp column, e.g. `CURRENT_TIMESTAMP(6)`. */
  onUpdate?: string;
  /** Options of the column the table editor has no field for, as SQL (`INVISIBLE`), so that a change keeps them. */
  attributes?: string;
  /** Spatial columns (servers with SRID support): the `SRID <n>` constraint on the column, if any. */
  srid?: number;
  /** SQL Server only: default constraint name. */
  defaultConstraintName?: string;
  /** SQL Server only: whether column has the ROWGUIDCOL property. */
  isRowGuidCol?: boolean;
  /** SQL Server only: identity seed value. */
  identitySeed?: string;
  /** SQL Server only: identity increment value. */
  identityIncrement?: string;
}

export interface IndexInfo {
  name: string;
  columns: string[];
  unique: boolean;
  type: string;
  /** Per-column prefix length (`col(16)`), aligned with `columns`; null = full column. */
  prefixLengths?: (number | null)[];
  /** Engines with partial indexes: the `WHERE` predicate of a partial index (verbatim, parens stripped). */
  predicate?: string;
  /** Per-column descending flag, aligned with `columns` (`PRAGMA index_xinfo.desc`). */
  descending?: boolean[];
  /** Per-entry flag — true = the `columns` entry is an expression, not an identifier. */
  expressions?: boolean[];
  /** Where the index came from — `c` = CREATE INDEX, `u`/`pk` = UNIQUE/PK constraint,
   *  `auto` = the implicit `sqlite_autoindex_*`. */
  origin?: 'c' | 'u' | 'pk' | 'auto';
  /** SQL Server only: whether index is the table's primary key constraint */
  isPrimaryKey?: boolean;
  /** SQL Server only: whether index enforces a unique constraint */
  isUniqueConstraint?: boolean;
  /** SQL Server: filter predicate expression for filtered indexes */
  filterDefinition?: string;
  /** SQL Server: whether the index is disabled */
  isDisabled?: boolean;
  /** SQL Server: non-key columns in INCLUDE (...) */
  includeColumns?: string[];
  /** SQL Server: an XML index that is the table's PRIMARY XML index (secondary ones need `USING XML INDEX`). */
  isPrimaryXml?: boolean;
  /** Options the editor has no field for, as SQL after the column list (`INVISIBLE`, `COMMENT '…'`). SQL Server: what an XML or spatial index needs
   *  (`USING XML INDEX [p] FOR PATH`, `USING GEOMETRY_AUTO_GRID WITH (BOUNDING_BOX = (…))`). */
  createOptions?: string;
}

export interface ForeignKeyInfo {
  name: string;
  column: string;
  referencedTable: string;
  referencedColumn: string;
  onDelete: string;
  onUpdate: string;
  referencedSchema?: string;
  /** SQL Server only: whether foreign key constraint is disabled */
  isDisabled?: boolean;
  /** SQL Server only: the key was added `WITH NOCHECK`, so rows may break it. */
  isNotTrusted?: boolean;
  /** A partition has the key from its parent table. */
  isInherited?: boolean;
  /** `MATCH FULL`. */
  isMatchFull?: boolean;
  /** What follows the actions, as it is written (`DEFERRABLE INITIALLY DEFERRED NOT VALID`). */
  attributes?: string;
}

// ── Table management types ────────────────────────────────────

/**
 * Full column definition used for CREATE TABLE / ALTER TABLE.
 * `originalName` tracks the column's prior name so an edit can emit
 * CHANGE COLUMN `old` `new` ... instead of DROP + ADD (data-safe rename).
 */
export interface ColumnDefinition {
  name: string;
  /** Set when loading an existing table for edit. If name !== originalName → CHANGE COLUMN. */
  originalName?: string;
  /** Base type keyword: "VARCHAR", "INT", "TEXT", etc. */
  type: string;
  /** Optional length/precision: "255" for VARCHAR, "10,2" for DECIMAL */
  length?: string;
  nullable: boolean;
  /** Raw SQL expression for the default value, e.g. "'hello'", "0", "CURRENT_TIMESTAMP" */
  defaultValue?: string;
  isPrimaryKey: boolean;
  isAutoIncrement: boolean;
  isUnique: boolean;
  unsigned?: boolean;
  /** column is declared `<type>[]`. */
  isArray?: boolean;
  comment?: string;
  /** ON UPDATE clause, e.g. "CURRENT_TIMESTAMP" — only for TIMESTAMP/DATETIME columns */
  onUpdate?: string;
  isGenerated?: boolean;
  generationExpression?: string;
  generationType?: 'VIRTUAL' | 'STORED';
  /** Identity column (`GENERATED … AS IDENTITY`). Distinct from a plain
   *  SERIAL: both set `isAutoIncrement`, but only an identity column carries this. */
  identity?: 'ALWAYS' | 'BY DEFAULT';
  collation?: string;
  /** Options of the column the editor has no field for, as SQL (`INVISIBLE`), so that a change keeps them. */
  attributes?: string;
  /** Spatial columns (servers with SRID support): the `SRID <n>` constraint, e.g. 4326. */
  srid?: number;
  /** SQL Server only: default constraint name from live catalog. */
  defaultConstraintName?: string;
  /** SQL Server only: identity seed value. */
  identitySeed?: string;
  /** SQL Server only: identity increment value. */
  identityIncrement?: string;
  /** the domain this column was declared with. `type` then holds the domain's base type. */
  domain?: { name: string; checks: string[]; notNull?: boolean };
}

export interface IndexDefinition {
  name: string;
  columns: string[];
  unique: boolean;
  /** Storage algorithm / access method (e.g. BTREE/HASH/FULLTEXT/SPATIAL, or
   *  BTREE/HASH/GIN/GIST/SPGIST/BRIN. SQL Server: CLUSTERED/NONCLUSTERED/CLUSTERED COLUMNSTORE/NONCLUSTERED COLUMNSTORE/XML.
   *  See src/dialects/table-editor/*.ts for which values each dialect actually offers. */
  indexType:
    | 'BTREE'
    | 'HASH'
    | 'FULLTEXT'
    | 'SPATIAL'
    | 'GIN'
    | 'GIST'
    | 'SPGIST'
    | 'BRIN'
    | 'CLUSTERED'
    | 'NONCLUSTERED'
    | 'CLUSTERED COLUMNSTORE'
    | 'NONCLUSTERED COLUMNSTORE'
    | 'XML';
  /** True for the implicit PRIMARY KEY index (not shown in Indexes tab) */
  /** SQL Server: PRIMARY XML index (vs a secondary one). */
  isPrimaryXml?: boolean;
  /** SQL Server: the index backs a UNIQUE constraint, so it is re-created as `ADD CONSTRAINT … UNIQUE`. */
  isUniqueConstraint?: boolean;
  /** Options the editor has no field for, as SQL after the column list. SQL Server: what an XML or spatial index needs. */
  createOptions?: string;
  isPrimary: boolean;
  /** Engines with partial indexes: `WHERE` predicate for a partial index (bare expression, no `WHERE` keyword). */
  predicate?: string;
  /** Per-column descending flags, aligned with `columns`. */
  descending?: boolean[];
  /** Per-entry flag — true = the `columns` entry is a raw expression, not an identifier. */
  expressions?: boolean[];
  /** Per-column prefix length (`col(16)`), aligned with `columns`; null/absent = full column. */
  prefixLengths?: (number | null)[];
  /** Non-key included columns (`INCLUDE (...)`). */
  includeColumns?: string[];
}

export interface ForeignKeyDefinition {
  name: string;
  columns: string[];
  referencedTable: string;
  referencedColumns: string[];
  onUpdate: 'CASCADE' | 'SET NULL' | 'RESTRICT' | 'NO ACTION' | 'SET DEFAULT';
  onDelete: 'CASCADE' | 'SET NULL' | 'RESTRICT' | 'NO ACTION' | 'SET DEFAULT';
  referencedSchema?: string;
}

export interface CheckConstraintDefinition {
  name: string;
  expression: string;
  enforced: boolean;
}

// ── Exclusion constraints ─────────────────────────────────

export interface ExclusionConstraintDefinition {
  name: string;
  /** Everything after the constraint name and "EXCLUDE" keyword, e.g. "USING gist (room_id WITH =, during WITH &&)" */
  definition: string;
}

export interface TableDefinition {
  name: string;
  columns: ColumnDefinition[];
  /** Non-primary indexes; PRIMARY KEY is derived from columns with isPrimaryKey=true */
  indexes: IndexDefinition[];
  foreignKeys?: ForeignKeyDefinition[];
  checks?: CheckConstraintDefinition[];
  /** Dialect-specific constraint options */
  exclusions?: ExclusionConstraintDefinition[];
  /** e.g. "RANGE (created_at)" — presence makes this a partitioned parent table */
  partitionBy?: string;
  /** row-level-security state, for the SQL Code reference preview. Populated by
   *  fetchTableDefinition; NOT part of the change-detector — RLS is edited live in the RLS tab. */
  rls?: { enabled: boolean; forced: boolean; policies: RlsPolicyInfo[] };
  /** Partition state for the SQL Code reference preview. Populated by fetchTableDefinition;
   *  NOT part of the change-detector — partitioning is managed via the Partitions tab or DB. */
  partitionInfo?: PartitionedTableInfo;
  engine?: string; // e.g. "InnoDB"
  charset?: string; // e.g. "utf8mb4"
  collation?: string; // e.g. "utf8mb4_unicode_ci"
  comment?: string;
  autoIncrementStart?: string;
  /** Options of the table the editor has no field for, as SQL (`WITH SYSTEM VERSIONING`), shown with its definition. */
  tableOptions?: string;
  rowFormat?: 'DEFAULT' | 'DYNAMIC' | 'FIXED' | 'COMPRESSED' | 'REDUNDANT' | 'COMPACT' | 'PAGE';
  /** Tables declared `WITHOUT ROWID`: emit `WITHOUT ROWID` after the column list. */
  withoutRowid?: boolean;
  /** Tables declared `STRICT`: emit `STRICT` after the column list (engine ≥ 3.37). */
  strict?: boolean;
  /** Virtual tables: this is a `CREATE VIRTUAL TABLE … USING <module>` table (e.g. FTS5). The
   *  structured editor can't rebuild it — it opens read-only. */
  isVirtual?: boolean;
  /** Virtual tables: the virtual-table module (`fts5`, `rtree`, …) when {@link isVirtual}. */
  virtualModule?: string;
  /** Schema name (e.g. 'dbo', 'public'). */
  schema?: string;
  /** SQL Server only: temporal table type. */
  temporalType?: 'HISTORY' | 'SYSTEM_VERSIONED_TEMPORAL_TABLE' | 'HISTORY_TABLE';
}

// ── View types ───────────────────────────────────────────────

export interface ViewDefinition {
  name: string;
  /** The SELECT ... body of the view */
  body: string;
  algorithm?: 'UNDEFINED' | 'MERGE' | 'TEMPTABLE';
  securityType?: 'DEFINER' | 'INVOKER';
  checkOption?: 'NONE' | 'CASCADED' | 'LOCAL';
  definer?: string;
  /** Materialized views: populate with data immediately on CREATE */
  withData?: boolean;
  /** SQL Server: WITH SCHEMABINDING (required for indexed views) */
  schemaBinding?: boolean;
}

// ── Trigger types ─────────────────────────────────────────────

export interface TriggerInfo {
  name: string;
  event: 'INSERT' | 'UPDATE' | 'DELETE';
  /**
   * For dialects that support triggers firing on multiple events (e.g. SQL Server with
   * `multipleEvents: true`), the full set of events. When present, {@link event}
   * holds the first event of the set for callers that only read the singular field.
   */
  events?: Array<'INSERT' | 'UPDATE' | 'DELETE'>;
  /** `INSTEAD OF` is valid on updatable views (for dialects that support it). */
  timing: 'BEFORE' | 'AFTER' | 'INSTEAD OF';
  table: string;
  definer?: string;
  created?: string;
  actionOrder?: number;
  /** SQL Server: the trigger is disabled (`DISABLE TRIGGER`), so it exists but does not fire. */
  isDisabled?: boolean;
  sqlMode?: string;
}

export interface TriggerDefinition {
  name: string;
  event: 'INSERT' | 'UPDATE' | 'DELETE';
  /**
   * For dialects that support triggers firing on multiple events (e.g. SQL Server with
   * `multipleEvents: true`), the full set of events. When present, {@link event}
   * holds the first event of the set for callers that only read the singular field.
   */
  events?: Array<'INSERT' | 'UPDATE' | 'DELETE'>;
  /** `INSTEAD OF` is valid on updatable views (for dialects that support it). */
  timing: 'BEFORE' | 'AFTER' | 'INSTEAD OF';
  /** The table this trigger is associated with */
  table: string;
  /** The trigger body SQL (between BEGIN and END) */
  body: string;
  /** file engines: the verbatim `CREATE TRIGGER …` text as stored in `sqlite_master`, for a
   *  byte-exact re-emit (SQL export). `body` above is just the action. */
  rawSql?: string;
  /** `UPDATE OF col1, col2` — column list narrowing an UPDATE trigger (for dialects that support it). */
  updateOfColumns?: string[];
  /** `WHEN (expr)` guard condition (for dialects that support it). */
  condition?: string;
  definer?: string;
  created?: string;
  /** SQL Server: the trigger is disabled (`DISABLE TRIGGER`), so it exists but does not fire. */
  isDisabled?: boolean;
  actionOrder?: number;
  sqlMode?: string;
  orderType?: 'FOLLOWS' | 'PRECEDES' | 'DEFAULT';
  orderAnchor?: string;
}

// ── Event types ───────────────────────────────────────────────

export interface EventInfo {
  name: string;
  status: 'ENABLED' | 'DISABLED' | 'SLAVESIDE_DISABLED' | 'REPLICA_SIDE_DISABLED';
  type: 'ONE TIME' | 'RECURRING';
  execute_at?: string;
  interval_value?: string;
  interval_field?: string;
  definer?: string;
  created?: string;
  starts?: string;
  ends?: string;
  timezone?: string;
  comment?: string;
  last_executed?: string;
  /** The SQL mode the event was made under. */
  sqlMode?: string;
}

export interface EventDefinition {
  name: string;
  /** The SQL body of the event */
  body: string;
  type: 'ONE TIME' | 'RECURRING';
  status: 'ENABLE' | 'DISABLE' | 'DISABLE ON SLAVE';
  /** ISO datetime string for ONE TIME events */
  execute_at?: string;
  interval_value?: string;
  interval_field?: string;
  starts?: string;
  ends?: string;
  timezone?: string;
  onCompletion?: 'PRESERVE' | 'NOT PRESERVE';
  comment?: string;
  definer?: string;
  last_executed?: string;
  /** The SQL mode the event was made under, which is the one its body runs under. */
  sqlMode?: string;
}

export type DashboardWidgetType =
  | 'auto'
  | 'line'
  | 'smoothline'
  | 'combo'
  | 'area'
  | 'stackedarea'
  | 'stackedarea100'
  | 'steppedarea'
  | 'stackedsteppedarea'
  | 'stackedsteppedarea100'
  | 'column'
  | 'stackedcolumn'
  | 'stackedcolumn100'
  | 'bar'
  | 'stackedbar'
  | 'stackedbar100'
  | 'pie'
  | 'doughnut'
  | 'pie3d'
  | 'timeseries'
  | 'heatmap'
  | 'histogram'
  | 'statetimeline'
  | 'statushistory'
  | 'scatter'
  | 'xy'
  | 'metric'
  | 'stat'
  | 'gauge'
  | 'bargauge'
  | 'table'
  | 'logs'
  | 'text'
  | 'radar'
  | 'funnel'
  | 'treemap'
  | 'candlestick';

// ── Panel Options & Field Configurations ────────────────────────

export interface ThresholdStep {
  value: number | null; // null for base/default step
  color: string;
}

export interface ThresholdConfig {
  mode: 'absolute' | 'percentage';
  steps: ThresholdStep[];
}

/**
 * Value mapping: turns a raw value into display text and/or a color. The first mapping that matches wins.
 * `value` matches the exact text of the value, `range` a number in [from, to] (either end open when absent), `regex` the
 * text against a pattern, and `special` null, NaN, empty text, true or false.
 */
export interface ValueMapping {
  type: 'value' | 'range' | 'regex' | 'special';
  /** For `value`: the exact value to match, compared as text. */
  value?: string;
  /** For `range`: inclusive lower bound. */
  from?: number;
  /** For `range`: inclusive upper bound. */
  to?: number;
  /** For `regex`: the pattern the value's text must match. */
  pattern?: string;
  /** For `special`: which kind of value matches. */
  match?: 'null' | 'nan' | 'empty' | 'true' | 'false';
  /** Text shown instead of the value (the value itself when absent). */
  text?: string;
  /** Color for the value (cell, state, stat or bar), any CSS color. */
  color?: string;
}

export interface FieldConfig {
  unit?: string;
  decimals?: number;
  min?: number;
  max?: number;
  color?: string;
  thresholds?: ThresholdConfig;
  /** Value mappings, tried in order (stat, table, bar gauge, state timeline, status history). */
  mappings?: ValueMapping[];
  custom?: Record<string, unknown>;
}

interface FieldOverrideMatcher {
  id: 'byName' | 'byRegexp' | 'byType';
  options: string;
}

interface FieldOverrideProperty {
  id: 'unit' | 'decimals' | 'min' | 'max' | 'color' | 'custom.chartType';
  value: unknown;
}

export interface FieldOverride {
  matcher: FieldOverrideMatcher;
  properties: FieldOverrideProperty[];
}

export interface DataTransformation {
  id: 'renameFields' | 'filterByValue' | 'groupByAggregate' | 'calculateField';
  options: Record<string, unknown>;
}

export interface DashboardWidgetTarget {
  id: string;
  sql: string;
  refId?: string; // 'A', 'B', etc.
  hide?: boolean;
}

export interface LegendOptions {
  show?: boolean;
  displayMode?: 'list' | 'table';
  placement?: 'top' | 'bottom' | 'left' | 'right';
  calcs?: ('avg' | 'min' | 'max' | 'sum' | 'last' | 'count')[];
}

export interface DashboardWidgetOptions {
  smooth?: boolean;
  area?: boolean;
  stacked?: boolean;
  donut?: boolean;
  min?: number;
  max?: number;
  text?: string;
  colorPalette?: string;
  /** Explicit color overrides keyed by series name (bar/line) or category value (pie/doughnut) */
  seriesColors?: Record<string, string>;
  showLegend?: boolean;
  showGrid?: boolean;
  lineWidth?: number;
  lineDashType?: 'solid' | 'dashed' | 'dotted';
  showPoints?: boolean;
  pointSize?: number;
  pointShape?: 'circle' | 'rect' | 'triangle' | 'diamond' | 'pin' | 'arrow';
  showDataLabels?: boolean;
  dataLabelPosition?: 'top' | 'bottom' | 'left' | 'right' | 'inside';
  logScale?: boolean;
  slantLabels?: number;
  /** Title label rendered along the horizontal (category) axis */
  hAxisTitle?: string;
  /** How date/datetime axis values are formatted: 'auto' | 'date' | 'time' | 'datetime' | 'iso' */
  dateFormat?: 'auto' | 'date' | 'time' | 'datetime' | 'iso';
  /** Title label rendered along the vertical (value) axis */
  vAxisTitle?: string;

  // ── Chart & axis title styling ──────────────────────────────
  /** Chart title text color (hex or resolved theme value) */
  titleColor?: string;
  /** Chart title font size in px */
  titleFontSize?: number;
  /** Chart title font family */
  titleFontFamily?: string;
  /** Chart title bold weight */
  titleBold?: boolean;
  /** Chart title italic style */
  titleItalic?: boolean;
  /** Chart title horizontal alignment */
  titleAlign?: 'left' | 'center' | 'right';
  /** Axis title text color (applies to both axis names) */
  axisTitleColor?: string;
  /** Axis title font size in px */
  axisTitleFontSize?: number;
  /** Axis title bold weight */
  axisTitleBold?: boolean;
  /** Axis title italic style */
  axisTitleItalic?: boolean;
  /** Number of major gridlines / value-axis splits (ECharts splitNumber). 0/undefined = auto */
  gridlineCount?: number;
  /** Reverse the vertical axis direction (largest value at bottom) */
  vAxisInvert?: boolean;
  areaOpacity?: number;
  cardBgColor?: string;
  backgroundColor?: string;
  borderColor?: string;
  fontFamily?: string;
  maximize?: boolean;
  plotNullValues?: boolean;
  compareMode?: boolean;
  textColor?: string;
  gaugeMin?: number;
  gaugeMax?: number;
  barWidth?: string | number;
  roseType?: string;
  sparkline?: boolean;
  unit?: string;
  markdownText?: string;
  legend?: LegendOptions;
  tooltipMode?: 'single' | 'multi' | 'none';
  /**
   * How threshold steps are drawn on axis charts (line, area, bar): not at all (default), as lines, as dashed lines, as
   * filled regions, or as both lines and regions.
   */
  thresholdsStyle?: 'off' | 'line' | 'dashed' | 'area' | 'line+area';
  /** Reduce the rows of the value column to one number (gauge). Default 'first'. */
  valueCalc?: 'last' | 'first' | 'mean' | 'min' | 'max' | 'sum' | 'count';

  // ── Scatter / XY chart options ─────────────────────────────
  /** Show a linear regression trend line on scatter charts */
  scatterRegressionLine?: boolean;
  /** Column to use as the bubble radius (third dimension) */
  scatterBubbleSizeColumn?: string;
  /** Scale factor applied to bubble sizes (default 1) */
  scatterBubbleScale?: number;
  /** Regression/trend line curve fitting model */
  scatterTrendlineType?: 'linear' | 'exponential' | 'logarithmic' | 'power';

  // ── Heatmap options ────────────────────────────────────────
  /** Override the minimum value for the visual color map */
  heatmapMinValue?: number;
  /** Override the maximum value for the visual color map */
  heatmapMaxValue?: number;
  /** Color range preset for heatmap cells */
  heatmapColorScheme?: 'default' | 'cool' | 'warm' | 'greens' | 'reds' | 'blues' | 'spectral';
  /** Show value labels inside heatmap cells */
  heatmapShowLabels?: boolean;

  // ── Radar chart options ─────────────────────────────────────
  /** Shape of the radar spider-web: polygon (default) or circle */
  radarShape?: 'polygon' | 'circle';
  /** Opacity for the filled area on each radar series (0–1) */
  radarFillOpacity?: number;
  /** Show data point symbols on radar vertices */
  radarShowSymbols?: boolean;

  // ── Funnel chart options ────────────────────────────────────
  /** Sort order for funnel segments */
  funnelSort?: 'descending' | 'ascending' | 'none';
  /** Label alignment relative to the funnel body */
  funnelLabelPosition?: 'inside' | 'left' | 'right';
  /** Pixel gap between funnel segments */
  funnelGap?: number;

  // ── Treemap options ─────────────────────────────────────────
  /** Always show labels on treemap nodes (default: true) */
  treemapShowLabels?: boolean;
  /** Minimum visible node area in pixels (visibleMin) */
  treemapVisibleMin?: number;
  /** Border width between treemap nodes */
  treemapBorderWidth?: number;

  // ── Candlestick options ─────────────────────────────────────
  /** Color for bullish (up) candle bodies */
  candleUpColor?: string;
  /** Color for bearish (down) candle bodies */
  candleDownColor?: string;
  /** Color for the upper/lower shadows (wicks) */
  candleWickColor?: string;
  /** Show volume bars as a secondary series */
  candleShowVolume?: boolean;
  /** Column holding the open price (guessed from the column names when absent) */
  candleOpenColumn?: string;
  /** Column holding the high price */
  candleHighColumn?: string;
  /** Column holding the low price */
  candleLowColumn?: string;
  /** Column holding the close price */
  candleCloseColumn?: string;
  /** Column holding the traded volume, drawn when candleShowVolume is on */
  candleVolumeColumn?: string;

  // ── Histogram options ───────────────────────────────────────
  /** Number of bins to divide data into (default 10) */
  histogramBins?: number;
  /** Whether to show frequency count labels on each bar */
  histogramShowLabels?: boolean;

  // ── Gauge options ───────────────────────────────────────────
  /** Width of the gauge progress arc in pixels (default 12) */
  gaugeProgressWidth?: number;
  /** Number of major tick marks on the gauge arc */
  gaugeTickCount?: number;
  /** Apply threshold step colors to gauge arc segments */
  gaugeThresholdColoring?: boolean;
  /** Visual style of the gauge needle */
  gaugeStyle?: 'pointer' | 'progress';

  // ── Stat card options ───────────────────────────────────────
  /** Controls what color drives the stat value display */
  statColorMode?: 'value' | 'background' | 'threshold' | 'none';
  /** Font size override for the main stat value (px) */
  statFontSize?: number;
  /** Show change vs previous row as a delta indicator */
  statShowDelta?: boolean;
  /** Aggregation calculation applied to value column rows */
  statCalc?: 'last' | 'first' | 'max' | 'min' | 'mean' | 'sum' | 'count';
  /** Text alignment for stat card content */
  statTextAlignment?: 'left' | 'center' | 'right';
  /** Text prefix before stat value (e.g. "$") */
  statPrefix?: string;
  /** Text suffix after stat value (e.g. "ms" or "%") */
  statSuffix?: string;
  /** Number of decimal places override for stat value */
  statDecimals?: number;
  /** Delta display format */
  statDeltaMode?: 'percent' | 'absolute' | 'both';
  /** Invert delta indicator colors (increase = red/danger, decrease = green/success) */
  statDeltaInvert?: boolean;
  /** Custom label for delta text */
  statDeltaLabel?: string;
  /** Subtitle or description text for stat card */
  statSubtitle?: string;
  /** Font family override for stat subtitle */
  statSubtitleFontFamily?: string;
  /** Text color for stat subtitle */
  statSubtitleColor?: string;
  /** Font size for stat subtitle (px) */
  statSubtitleFontSize?: number;
  /** Bold text formatting for stat subtitle */
  statSubtitleBold?: boolean;
  /** Italic text formatting for stat subtitle */
  statSubtitleItalic?: boolean;
  /** Alignment override for stat subtitle */
  statSubtitleAlignment?: 'left' | 'center' | 'right';
  /** Value format for stat card */
  statValueFormat?: 'number' | 'currency' | 'percent' | 'datetime' | 'duration' | 'bytes';
  /** Font family override for main stat value */
  statFontFamily?: string;
  /** Bold text formatting for stat value */
  statValueBold?: boolean;
  /** Italic text formatting for stat value */
  statValueItalic?: boolean;
  /** Visual style of sparkline trend graph */
  sparklineMode?: 'line' | 'area' | 'bar';

  // ── Bar gauge options ───────────────────────────────────────
  /** Layout direction for bar gauge bars */
  barGaugeOrientation?: 'horizontal' | 'vertical';
  /** Display style: basic bar or LCD segmented */
  barGaugeMode?: 'basic' | 'lcd' | 'gradient';
  /** Height per bar item in pixels */
  barGaugeRowHeight?: number;
  /** Bar color: one palette color per bar (default) or the threshold step of its value */
  barGaugeColorMode?: 'palette' | 'thresholds';
  /** Show the value next to each bar (default true) */
  barGaugeShowValue?: boolean;

  // ── State timeline / status history options ────────────────
  /** Share of each row's height that the bars fill, 0.1 to 1 (default 0.9) */
  timelineRowHeight?: number;
  /** Write the value on each region or cell: when it fits (default), always, or never */
  timelineShowValues?: 'auto' | 'always' | 'never';
  /** State timeline: join consecutive equal values into one region (default true) */
  timelineMergeValues?: boolean;
  /** Color of a value with no mapping: by threshold step (numbers) or by palette per distinct value (default) */
  timelineColorMode?: 'palette' | 'thresholds';
  /** Column that names each row in long data (time, name, value); each value column is a row when absent */
  timelineGroupColumn?: string;
  /** Status history: share of each column's width the cells fill, 0.1 to 1 (default 0.9) */
  statusColumnWidth?: number;

  // ── Pie / Doughnut options ──────────────────────────────────
  /** Always show data labels on pie slices (not just on hover) */
  pieShowLabels?: boolean;
  /** What to display in pie labels */
  pieLabelFormat?: 'name' | 'value' | 'percent' | 'name+percent';
  /** Inner radius percentage for donut charts (e.g. "40%") */
  donutInnerRadius?: string;
  /** Width of the border stroke drawn between pie/doughnut slices (px). GS default 1 */
  pieBorderWidth?: number;
  /** Color of the slice separator border. GS default white */
  pieBorderColor?: string;

  // ── Table options ───────────────────────────────────────────
  /** Alternate row background color for readability */
  tableStriped?: boolean;
  /** Column to use for row-level conditional coloring */
  tableColorColumn?: string;

  // ── Logs options ────────────────────────────────────────────
  /** Column to read log level from (used to color rows) */
  logsLevelColumn?: string;
  /** Column to read the timestamp from */
  logsTimestampColumn?: string;
  /** Wrap long log lines instead of truncating */
  logsWrapLines?: boolean;
}

/** Rows from an extension instead of a query. The config is the extension's own. It is saved, so it holds no secret. */
export interface DashboardWidgetSource {
  /** `<extension>.<source>`. */
  kind: string;
  config: Readonly<Record<string, unknown>>;
}

export interface DashboardWidget {
  id: string;
  title: string;
  type: DashboardWidgetType;
  sql: string; // Default primary query target
  /** Query mode for search-engine widgets ('sql' | 'esql'). Absent means 'sql'. */
  queryMode?: 'sql' | 'esql';
  targets?: DashboardWidgetTarget[];
  connectionId?: string;
  database?: string;
  /** Set, it is where the rows come from, and `sql` is not run. An app that does not know it keeps it. */
  source?: DashboardWidgetSource;
  // Position/sizing on a 12-column grid
  x: number;
  y: number;
  w: number;
  h: number;
  // Map columns from SQL query results to chart properties
  xAxisColumn?: string;
  yAxisColumns?: string[]; // Multiple series for bar/line charts
  labelColumn?: string; // Pie name
  valueColumn?: string; // Pie/gauge/metric value
  // Visual & Field configurations
  options?: DashboardWidgetOptions;
  fieldConfig?: {
    defaults?: FieldConfig;
    overrides?: FieldOverride[];
  };
  transformations?: DataTransformation[];
  // Execution status (run state: never persisted, see dashboardSerialization)
  output?: DashboardWidgetOutput | null;
  isRunning?: boolean;
  error?: string;
  /** Epoch ms of the last successful run. Run state, never persisted. */
  lastRunAt?: number;
  /** Rows kept per run (default 10,000, at most 100,000). */
  maxRows?: number;
  // Per-widget parameters override (fallback if not using global context)
  timeRange?: string;
  refreshInterval?: string;
  variables?: DashboardVariable[];
}

export interface DashboardWidgetOutput {
  rows: Record<string, unknown>[];
  fields: FieldInfo[];
  affectedRows?: number;
  executionTimeMs: number;
  /** Error message if the query failed */
  error?: string;
  /** True if rows were capped (default widget row cap) */
  truncated?: boolean;
  /** Rows the server produced when the result was capped (chart widgets) */
  totalRows?: number;
  /** The query this came from. The widget's own text may have changed since. */
  sql?: string;
}

export interface DashboardVariable {
  name: string;
  label?: string;
  type?: 'query' | 'custom' | 'textbox';
  querySql?: string;
  connectionId?: string;
  database?: string;
  options: string[];
  value: string | string[]; // Can be single string or array if multi-select
  multi?: boolean;
  includeAll?: boolean;
  allValue?: string;
  regex?: string;
  refresh?: 'onDashboardLoad' | 'onTimeRangeChange';
}

export interface GlobalTimeRange {
  from: string; // ISO 8601 string when absolute; relative expression ('now-1h', 'today') when relative
  to: string; // ISO 8601 string when absolute; 'now' or expression when relative
  relative?: string; // Present only when relative; undefined when absolute
}

export type ParameterType = 'string' | 'number' | 'boolean' | 'null';

export interface ParameterInput {
  type: ParameterType;
  value: string;
  /** Set when the user picked the type; inference never overrides a pinned type. */
  pinned?: boolean;
  /**
   * The user deliberately bound an empty string. A string entry whose value is blank without this
   * flag is an untouched placeholder (older releases stored those, and blocked the run on them).
   */
  allowEmpty?: boolean;
}

export interface DashboardDocument {
  /** 1: original format. 2: widgets inherit the board's time range and refresh unless they override. */
  version: 1 | 2;
  metadata: {
    title: string;
    /** Where a new widget starts. A widget or variable never queries it on its own: each names its own connection. */
    defaultConnectionId?: string;
    defaultDatabase?: string;
    /**
     * Every widget and query variable names its own connection and database. Missing on dashboards saved when an empty
     * one meant the default above; loading fills those in.
     */
    sourcesExplicit?: boolean;
    /** Time zone of the time macros and calendar ranges: 'local' (default), 'UTC' or an IANA id. */
    timezone?: string;
    createdAt: string;
    updatedAt: string;
  };
  timeRange?: GlobalTimeRange;
  refreshInterval?: string;
  variables?: DashboardVariable[];
  widgets: DashboardWidget[];
}

export interface FunctionInfo {
  name: string;
  language: string;
  returnType: string;
  argTypes: string;
  definition?: string;
}

export interface FunctionDefinition {
  name: string;
  argTypes: string;
  returnType: string;
  language: string;
  /** Full CREATE OR REPLACE FUNCTION DDL */
  definition: string;
  /** The SQL mode the routine was made under, which is the one it runs under. */
  sqlMode?: string;
}

/** What the save of a routine or view that went through still has to tell the user. */
export interface ObjectSaveResult {
  warnings: string[];
  /** A view has moved to its new name, and the old one is gone. */
  isRenamed?: boolean;
}

export interface SequenceInfo {
  name: string;
  dataType: string;
  startValue?: string;
  minValue?: string;
  maxValue?: string;
  incrementBy?: string;
  cycle?: boolean;
}

export interface SequenceDefinition {
  name: string;
  schema?: string;
  dataType: string;
  startValue?: string;
  minValue?: string;
  maxValue?: string;
  incrementBy?: string;
  cycle?: boolean;
  cacheSize?: string;
  ownedBy?: string;
}

// ── Custom type (enum) ────────────────────────────────────────

export interface EnumTypeInfo {
  name: string;
  schema: string;
  /** Ordered enum labels, e.g. ['pending', 'paid', 'shipped'] */
  values: string[];
}

export interface CompositeTypeField {
  name: string;
  type: string;
}

export interface CompositeTypeInfo {
  name: string;
  schema: string;
  fields: CompositeTypeField[];
}

export interface DomainInfo {
  name: string;
  schema: string;
  /** Underlying type, e.g. "integer" */
  baseType: string;
  notNull: boolean;
  default?: string;
  /** CHECK constraint expression(s) applied to the domain, if any */
  checks: string[];
}

// ── Roles & grants ────────────────────────────────────────

export interface RoleInfo {
  name: string;
  isSuperuser: boolean;
  canLogin: boolean;
  canCreateDb: boolean;
  canCreateRole: boolean;
  canReplicate: boolean;
  inherit: boolean;
  /** -1 = unlimited */
  connectionLimit: number;
  validUntil?: string;
  memberOf: string[];
}

export interface RoleDefinition {
  name: string;
  /** Only sent on create, or on edit when the user typed a new one */
  password?: string;
  canLogin: boolean;
  isSuperuser: boolean;
  canCreateDb: boolean;
  canCreateRole: boolean;
  canReplicate: boolean;
  inherit: boolean;
  /** Raw text field; '-1' means unlimited */
  connectionLimit?: string;
  validUntil?: string;
  memberOf?: string[];
}

export type GrantObjectType = 'table' | 'schema' | 'database' | 'sequence';

export interface GrantInfo {
  grantee: string;
  objectType: GrantObjectType;
  objectName: string;
  schema?: string;
  privilege: string;
  isGrantable: boolean;
}

export interface GrantDefinition {
  grantee: string;
  objectType: GrantObjectType;
  objectName: string;
  schema?: string;
  privileges: string[];
  withGrantOption?: boolean;
}

// ── Row-level security policies ───────────────────────────

export type RlsCommand = 'ALL' | 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';

export interface RlsPolicyInfo {
  name: string;
  table: string;
  schema: string;
  command: RlsCommand;
  permissive: boolean;
  roles: string[];
  using?: string;
  withCheck?: string;
}

export interface RlsPolicyDefinition {
  name: string;
  command: RlsCommand;
  permissive: boolean;
  roles: string[];
  using?: string;
  withCheck?: string;
}

export interface RlsStatusInfo {
  enabled: boolean;
  forced: boolean;
}

// ── Extensions ────────────────────────────────────────────

export interface ExtensionInfo {
  name: string;
  version: string;
  schema: string;
  comment?: string;
}

export interface AvailableExtensionInfo {
  name: string;
  defaultVersion: string;
  comment?: string;
  isInstalled: boolean;
}

// ── pg_stat_statements ────────────────────────────────────

export interface TopQueryInfo {
  query: string;
  calls: number;
  totalTimeMs: number;
  meanTimeMs: number;
  rows: number;
}

// ── ERD types ─────────────────────────────────────────────────────────────────

/** Full data for one table used by the ERD viewer */
export interface ErdTableData {
  table: TableInfo;
  columns: ColumnInfo[];
  foreignKeys: ForeignKeyInfo[];
  indexes: IndexInfo[];
}

/** Saved (x,y) position for one ERD node (table card) */
export interface ErdNodePosition {
  tableName: string;
  x: number;
  y: number;
}

// ── Run SQL File ────────────────────────────────────────────────────────────

/** Where a script's statements run. */
export type RunFileTargetMode =
  /** The file decides: `USE`, `\c`, `CREATE DATABASE` and `DROP DATABASE` are honoured. */
  | 'as-written'
  /** Everything runs against the picked database; the file's own database directives are skipped. */
  | 'selected'
  /** A new database (`newDatabase`) is created first and everything runs inside it. */
  | 'new';

/** Which statements of the script are allowed to run. */
export type RunFileContentFilter =
  | 'all'
  /** Skips `DROP …` and `TRUNCATE`, so existing objects and rows are left alone. */
  | 'no-drops'
  /** Runs only `INSERT`/`REPLACE`/`UPDATE`/`DELETE` and session `SET`s: loads rows into tables that already exist. */
  | 'data-only';

export interface RunFileOptions {
  targetMode?: RunFileTargetMode;
  /** Required when `targetMode` is `new`. */
  newDatabase?: string;
  contentFilter?: RunFileContentFilter;
  /** `stop` (default) aborts on the first failing statement; `continue` collects the errors and goes on. */
  onError?: 'stop' | 'continue';
  /** Parse and classify the whole file and report what would happen, without running anything. */
  dryRun?: boolean;
}

export interface RunFileStatementError {
  /** 1-based position of the statement in the file. */
  index: number;
  /** 1-based line the statement starts on. */
  line: number;
  message: string;
  /** First 200 characters of the statement. */
  statement: string;
}

export interface RunFileResult {
  /** Statements read from the file (executed + skipped + failed). */
  statementsCount: number;
  executed: number;
  /** Skipped by the target mode or the content filter. */
  skipped: number;
  failed: number;
  errors: RunFileStatementError[];
  /** Databases the executed statements targeted, in first-use order. */
  databases: string[];
  stats: { tablesCreated: number; inserts: number; drops: number };
  dryRun: boolean;
}

/** What a quick line scan of the start of a script found (see `query:scan-file`). */
export interface RunFileScan {
  sizeBytes: number;
  /** Bytes read; less than `sizeBytes` when the scan stopped at its cap. */
  scannedBytes: number;
  truncated: boolean;
  encoding: 'utf8' | 'utf16le';
  /** Databases named by `USE` / `\c`. */
  useDatabases: string[];
  createDatabases: string[];
  dropDatabases: string[];
  tablesCreated: number;
  inserts: number;
  /** `DROP TABLE|VIEW|…` and `TRUNCATE` statements. */
  drops: number;
}
