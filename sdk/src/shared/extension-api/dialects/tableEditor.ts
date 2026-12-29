import type { IndexDefinition } from '@shared/types/query.types';

export interface TypeOption {
  value: string;
  label: string;
}

export interface TypeGroup {
  group: string;
  types: string[];
}

/**
 * Per-dialect catalog of column data types and the rules governing them — one real
 * implementation per dialect. Previously Postgres and file engines borrowed another dialect's length/unsigned/
 * auto-increment rules by lexical coincidence (same type keywords happening to overlap),
 * which is how Postgres ended up missing BIT/BIT VARYING and unable to set a TIMESTAMPTZ
 * precision — those borrowed rules simply never had those types to begin with.
 */
export interface ColumnTypeCatalog {
  typeGroups: TypeGroup[];
  supportsLength(type: string): boolean;
  supportsUnsigned(type: string): boolean;
  supportsAutoIncrement(type: string): boolean;
  defaultLengths: Record<string, string | undefined>;
  validateLength(type: string, length?: string): string | null;
  /** Splits a raw catalog type string (as loaded from an existing column) into base type +
   *  length, canonicalizing any catalog spelling that diverges from this dialect's dropdown
   *  name (e.g. Postgres's "character varying" → "VARCHAR"). Omit when the dialect's catalog
   *  spelling already matches its dropdown names verbatim — callers fall back to the generic
   *  `parseColumnType` from core/sql/columnType.ts in that case. */
  parseLoadedType?(rawType: string): {
    type: string;
    length?: string;
    unsigned?: boolean;
    isArray?: boolean;
  };
  /** Strips a raw catalog default-value expression down to its bare, editable form (e.g.
   *  Postgres's `'member'::user_role` → `member`). Omit when the dialect's schema introspection
   *  never decorates defaults this way — callers use the raw value unchanged in that case. */
  normalizeDefaultValue?(raw: string): string;
}

/**
 * Per-dialect description of which Table Editor features/fields/options exist. Replaces
 * scattered `dialect === 'x'` checks in TableEditor.tsx and its sub-components with one
 * object each component reads. A `null` header field means "this field doesn't exist for
 * this dialect"; an options array both answers "does it exist" (non-empty) and "what can
 * you pick" in one place, so a dropdown's options can never drift from its existence gate.
 */
export type ForeignKeyAction = 'CASCADE' | 'SET NULL' | 'RESTRICT' | 'NO ACTION' | 'SET DEFAULT';

/** What `TableEditorCapabilities.validateTableOptions` checks: the table options and the named columns. */
export interface TableOptionsDraft {
  withoutRowid: boolean;
  strict: boolean;
  columns: Array<{
    name: string;
    type?: string;
    isPrimaryKey?: boolean;
    isAutoIncrement?: boolean;
  }>;
}

export interface TableEditorCapabilities {
  /** Whether this dialect has a relational table-DDL visual editor. False for a document engine. */
  supported: boolean;
  columnTypes: ColumnTypeCatalog;
  /** Errors for table options the engine rejects at CREATE time (`WITHOUT ROWID` without a primary key, a `STRICT`
   *  column of a type it does not allow), caught before save. Omit when the dialect has no such options. */
  validateTableOptions?(draft: TableOptionsDraft): string[];
  /** Whether a secondary index has what its CREATE needs, for an engine whose index types define it by more than its
   *  key columns. Omitted: an index needs at least one key column. */
  isIndexDefinable?(index: IndexDefinition): boolean;

  tabs: {
    foreignKeys: boolean;
    checks: boolean;
    exclusions: boolean;
    /** Whether this dialect can have partitioned tables at all. Actual tab visibility also
     *  requires mode === 'edit' && partitionInfo?.isPartitioned — that's runtime state the
     *  registry can't know, so callers still combine both. */
    partitions: boolean;
    /** Whether this dialect has RLS. Actual tab visibility also requires mode === 'edit'. */
    rls: boolean;
  };

  header: {
    engine: TypeOption[] | null;
    charset: TypeOption[] | null;
    rowFormat: TypeOption[] | null;
    partitionStrategy: TypeOption[] | null;
    autoIncrementStart: boolean;
    comment: boolean;
    /** `WITHOUT ROWID` table-option toggle. */
    withoutRowid: boolean;
    /** `STRICT` table-option toggle (engine ≥ 3.37). */
    strict: boolean;
  };

  column: {
    /** Default type/length for a brand-new column. */
    defaultNewColumnType: { type: string; length?: string };
    /** Default type for the auto-generated "id" primary key column on a brand-new table. */
    defaultPrimaryKeyType: { type: string };
    dragReorder: boolean;
    /** Whether this dialect has an "unsigned" concept at all (dialect-level; per-type
     *  refinement still comes from columnTypes.supportsUnsigned). */
    unsigned: boolean;
    comment: boolean;
    /** The "⚙️" column settings popover (collation + generated-column config). */
    settingsButton: boolean;
    /** Example collation shown as the placeholder of the settings popover's collation field. */
    collationPlaceholder: string;
    /** Empty = generated columns unsupported. 1 entry = no choice offered (e.g. Postgres: STORED only). */
    generatedColumnTypes: ('VIRTUAL' | 'STORED')[];
    /** True if this dialect preserves a loaded column's original case for unrecognized/custom
     *  types instead of uppercasing (today: Postgres only, for enum/composite/domain names —
     *  Postgres folds an unquoted identifier to lowercase, so uppercasing a custom type name
     *  on load makes it resolve to a type that doesn't exist). */
    preserveCustomTypeCase: boolean;
    /** Whether this dialect has an "array of type" concept at all (today: Postgres only). */
    supportsArrays: boolean;
    /** Whether making a column NOT NULL can turn its NULLs into a zero value (servers outside strict mode). Omitted: it is refused. */
    notNullMayRewriteNulls?: boolean;
    /** Offer an `SRID <n>` field for spatial columns in the settings popover when supported. */
    spatialSrid?: boolean;
  };

  index: {
    showTypeSelector: boolean;
    types: TypeOption[];
    /** Engines with partial indexes: allow a partial-index `WHERE` predicate. */
    partialPredicate?: boolean;
    /** Engines with expression indexes: allow free-text expression entries as index "columns". */
    expressions?: boolean;
    /** Per-column ASC/DESC ordering. */
    perColumnDirection?: boolean;
    /** Per-column prefix length (`col(16)`) — needed to index TEXT/BLOB columns on engines that ask for one. */
    perColumnPrefixLength?: boolean;
    /** Allow non-key INCLUDE columns (`INCLUDE (...)`). */
    includeColumns?: boolean;
  };

  foreignKey: {
    actions: TypeOption[];
    defaultAction: ForeignKeyAction;
    /** Postgres-only: can a FK reference a table in a different schema. */
    crossSchemaReferences: boolean;
  };

  check: {
    /** Whether CHECK constraints have an `ENFORCED` / `NOT ENFORCED` toggle. */
    showEnforcedToggle: boolean;
  };

  versionGates: {
    checksSupported(serverVersion?: string): boolean;
    checkConstraintsEnforcementSupported?(serverVersion?: string): boolean;
    spatialSridSupported?(serverVersion?: string): boolean;
    generatedColumnsSupported(serverVersion?: string): boolean;
    /** Whether the JSON column type exists at all on this server (e.g. SQL Server and servers with version-gated JSON). */
    jsonTypeSupported(serverVersion?: string): boolean;
    /** SQL Server: whether the VECTOR column type exists on this server (SQL Server 2025+). */
    vectorTypeSupported?(serverVersion?: string): boolean;
    /** Postgres only: declarative PARTITION BY (PG 10+). */
    partitionsSupported(serverVersion?: string): boolean;
    /** Postgres only: Row-Level Security (PG 9.5+). */
    rlsSupported(serverVersion?: string): boolean;
    /** Postgres only: BRIN index type (PG 9.5+). */
    brinIndexSupported(serverVersion?: string): boolean;
  };
}
