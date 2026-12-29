import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import type {
  ColumnTypeCatalog,
  TableOptionsDraft,
  TypeGroup
} from '@host/shared/dialects/tableEditor';

// SQLite's real type system is 5 storage classes / type affinities, determined by substring
// matching on the declared type name — not a fixed enum of keywords. These groups offer the
// conventional SQL-standard-looking names for each affinity (the ones real SQLite schemas
// actually use) rather than exposing the affinity names themselves as the only choices.
const typeGroups: TypeGroup[] = [
  {
    group: 'Integer Affinity',
    types: ['INTEGER', 'INT']
  },
  {
    group: 'Text Affinity',
    types: ['TEXT', 'VARCHAR', 'CHAR', 'CLOB']
  },
  {
    group: 'Real Affinity',
    types: ['REAL', 'DOUBLE', 'FLOAT']
  },
  {
    group: 'Numeric Affinity',
    types: ['NUMERIC', 'DECIMAL', 'BOOLEAN', 'DATE', 'DATETIME']
  },
  {
    group: 'Blob Affinity',
    types: ['BLOB']
  }
];

// SQLite never enforces a length/precision constraint — but accepting and round-tripping a
// documented one (as most real SQLite schemas do for VARCHAR(n)/NUMERIC(p,s)) is more useful
// than uniformly rejecting it. This is documentation-only: validateLength stays a no-op below
// since there's nothing SQLite itself would actually reject.
const withLength = new Set(['VARCHAR', 'CHAR', 'NUMERIC', 'DECIMAL']);

const defaultLengths: Record<string, string | undefined> = {};

function supportsLength(type: string): boolean {
  return withLength.has(type.toUpperCase());
}

function supportsUnsigned(): boolean {
  return false;
}

// Only a column declared exactly INTEGER PRIMARY KEY can alias the table's rowid and
// auto-increment — not merely "an integer-ish type" the way server dialects allow. This
// deliberately excludes the INT alias above: SQLite only grants rowid-alias behavior to the
// literal keyword INTEGER.
function supportsAutoIncrement(type: string): boolean {
  return type.toUpperCase() === 'INTEGER';
}

function validateLength(): string | null {
  return null;
}

/** `UNSIGNED` is a word of the type here and no flag, so it stays: `INT UNSIGNED`, `UNSIGNED BIG INT`. */
function parseLoadedType(rawType: string): { type: string; length?: string } {
  const [, base, length] = /^([^(]*)\(([^)]+)\)\s*$/.exec(rawType) ?? [];
  return length === undefined
    ? { type: rawType.trim().toUpperCase() }
    : { type: base.trim().toUpperCase(), length: length.trim() };
}

export const sqliteFamilyColumnTypeCatalog: ColumnTypeCatalog = {
  typeGroups,
  supportsLength,
  supportsUnsigned,
  supportsAutoIncrement,
  defaultLengths,
  validateLength,
  parseLoadedType
};

/** The only column types a `STRICT` table accepts (SQLite ≥ 3.37). */
const STRICT_COLUMN_TYPES = new Set(['INT', 'INTEGER', 'REAL', 'TEXT', 'BLOB', 'ANY']);

/**
 * Prerequisites SQLite enforces at `CREATE TABLE` time for the `WITHOUT ROWID` / `STRICT`
 * options. Returns human-readable messages for whatever is violated (empty = OK). Surfaced by
 * the Table Editor before save so the user gets a clear message instead of a raw driver error —
 * both are reachable from the editor's own defaults (a new table's `id` is AUTOINCREMENT, and
 * the type picker offers STRICT-incompatible types like VARCHAR / DATETIME).
 */
export function validateSqliteTableOptions(opts: TableOptionsDraft): string[] {
  const errors: string[] = [];
  const named = opts.columns.filter(c => c.name.trim());

  if (opts.withoutRowid) {
    if (!named.some(c => c.isPrimaryKey)) {
      errors.push('WITHOUT ROWID requires at least one PRIMARY KEY column');
    }
    const autoInc = named.filter(c => c.isAutoIncrement).map(c => c.name);
    if (autoInc.length > 0) {
      errors.push(`WITHOUT ROWID disallows AUTOINCREMENT (on ${autoInc.join(', ')})`);
    }
  }

  if (opts.strict) {
    const bad = named
      .filter(c => !STRICT_COLUMN_TYPES.has((c.type || '').toUpperCase()))
      .map(c => `"${c.name}" (${c.type || 'no type'})`);
    if (bad.length > 0) {
      errors.push(
        `STRICT tables allow only INT, INTEGER, REAL, TEXT, BLOB or ANY — fix ${bad.join(', ')}`
      );
    }
  }

  return errors;
}

export const sqliteFamilyTableEditorCapabilities: CapsInput<'tableEditor'> = {
  supported: true,
  columnTypes: sqliteFamilyColumnTypeCatalog,
  validateTableOptions: validateSqliteTableOptions,

  tabs: {
    foreignKeys: true,
    checks: true
  },

  header: {
    // The bundled better-sqlite3 ships SQLite well past 3.37, so STRICT is always available —
    // no runtime version gate (see the versionGates note below).
    withoutRowid: true,
    strict: true
  },

  column: {
    defaultNewColumnType: { type: 'TEXT' },
    defaultPrimaryKeyType: { type: 'INTEGER' },
    settingsButton: true,
    collationPlaceholder: 'e.g. NOCASE',
    generatedColumnTypes: ['VIRTUAL', 'STORED']
  },

  index: {
    partialPredicate: true,
    expressions: true,
    perColumnDirection: true
  },

  foreignKey: {
    actions: [
      { value: 'CASCADE', label: 'CASCADE' },
      { value: 'SET NULL', label: 'SET NULL' },
      { value: 'RESTRICT', label: 'RESTRICT' },
      { value: 'NO ACTION', label: 'NO ACTION' },
      { value: 'SET DEFAULT', label: 'SET DEFAULT' }
    ],
    defaultAction: 'CASCADE'
  },

  check: {},

  // No per-connection version gating: unlike a server dialect, "the SQLite version" is
  // whatever this app's bundled better-sqlite3 driver ships — a fixed constant of the build,
  // not something read off a live connection. There's nothing here to gate at runtime.
  versionGates: {
    checksSupported: () => true,
    generatedColumnsSupported: () => true,
    jsonTypeSupported: () => true,
    partitionsSupported: () => true,
    rlsSupported: () => true,
    brinIndexSupported: () => true
  }
};
