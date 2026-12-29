import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import type { ColumnTypeCatalog, TypeGroup } from '@host/shared/dialects/tableEditor';

// DuckDB 2.0 builtin column types. Unsigned integers are separate types, not a modifier. `ENUM`, `STRUCT`, `MAP` and
// `UNION` need their own member lists, and `LIST`/`ARRAY` are written `T[]` / `T[n]`, so none of those is offered as a
// bare name here: a user-defined enum type is handled as a custom type (like PostgreSQL's), and nested types are
// typed into the free-text type box. Aliases DuckDB accepts (INT, TEXT, STRING, DATETIME…) are normalised on load.
const typeGroups: TypeGroup[] = [
  {
    group: 'Integer',
    types: [
      'TINYINT',
      'SMALLINT',
      'INTEGER',
      'BIGINT',
      'HUGEINT',
      'UTINYINT',
      'USMALLINT',
      'UINTEGER',
      'UBIGINT',
      'UHUGEINT'
    ]
  },
  { group: 'Decimal', types: ['DECIMAL', 'FLOAT', 'DOUBLE'] },
  { group: 'String', types: ['VARCHAR'] },
  {
    group: 'Date / Time',
    types: ['DATE', 'TIME', 'TIMETZ', 'TIMESTAMP', 'TIMESTAMPTZ', 'INTERVAL']
  },
  { group: 'Boolean', types: ['BOOLEAN'] },
  { group: 'JSON', types: ['JSON'] },
  { group: 'Binary', types: ['BLOB', 'BIT'] },
  { group: 'Other', types: ['UUID'] }
];

// Only DECIMAL carries a parameter that is enforced (`DECIMAL(width, scale)`). `VARCHAR(n)` is accepted and
// ignored by DuckDB, so a length box for it would promise a constraint that does not exist.
function supportsLength(type: string): boolean {
  return type.toUpperCase() === 'DECIMAL';
}

function validateLength(type: string, length?: string): string | null {
  if (type.toUpperCase() !== 'DECIMAL' || !length) return null;
  const m = /^\s*(\d+)\s*(?:,\s*(\d+)\s*)?$/.exec(length);
  if (!m) return 'Use the form width or width,scale (for example 18,3).';
  const width = Number(m[1]);
  const scale = m[2] === undefined ? 0 : Number(m[2]);
  if (width < 1 || width > 38) return 'The width of a DECIMAL is 1 to 38.';
  if (scale > width) return 'The scale cannot be larger than the width.';
  return null;
}

// `duckdb_columns().data_type` spells some types in long form; fold them onto the dropdown's names. A trailing
// `[]` or `[n]` is a LIST or ARRAY of the base type.
const LOADED_TYPE_ALIASES: Record<string, string> = {
  'TIMESTAMP WITH TIME ZONE': 'TIMESTAMPTZ',
  'TIME WITH TIME ZONE': 'TIMETZ',
  'DOUBLE PRECISION': 'DOUBLE',
  REAL: 'FLOAT',
  INT: 'INTEGER',
  TEXT: 'VARCHAR',
  STRING: 'VARCHAR',
  BYTEA: 'BLOB',
  BOOL: 'BOOLEAN',
  DATETIME: 'TIMESTAMP'
};

function parseLoadedType(rawType: string): {
  type: string;
  length?: string;
  unsigned?: boolean;
  isArray?: boolean;
} {
  let raw = rawType.trim();
  // A fixed-size ARRAY (`INTEGER[3]`, `INTEGER[3][2]`) cannot be told apart from a LIST by an `isArray` flag, which has no
  // size: keep the whole text as the type, or a rebuild would silently turn it into `INTEGER[]`. The same goes for a list of
  // lists, where one flag stands for one `[]`.
  if (/\[\d+\]|\]\s*\[/.test(raw)) return { type: raw };
  const isArray = /\[\d*\]$/.test(raw);
  if (isArray) raw = raw.replace(/\[\d*\]$/, '');
  const paren = /^([^(]+)\((.*)\)$/.exec(raw);
  const base = (paren ? paren[1] : raw).trim().toUpperCase();
  // STRUCT(…), MAP(…), UNION(…) and ENUM(…) keep their member list as the type text.
  if (paren && ['STRUCT', 'MAP', 'UNION', 'ENUM'].includes(base)) {
    return { type: raw, ...(isArray ? { isArray } : {}) };
  }
  const type = LOADED_TYPE_ALIASES[base] ?? base;
  return {
    type,
    ...(paren ? { length: paren[2].replace(/\s+/g, '') } : {}),
    ...(isArray ? { isArray } : {})
  };
}

export const duckdbColumnTypeCatalog: ColumnTypeCatalog = {
  typeGroups,
  supportsLength,
  supportsUnsigned: () => false,
  // DuckDB has no AUTO_INCREMENT; a surrogate key is `DEFAULT nextval('sequence')`, which is a default, not a flag.
  supportsAutoIncrement: () => false,
  defaultLengths: { DECIMAL: '18,3' },
  validateLength,
  parseLoadedType
};

export const duckdbTableEditorCapabilities: CapsInput<'tableEditor'> = {
  supported: true,
  columnTypes: duckdbColumnTypeCatalog,

  tabs: {
    foreignKeys: true,
    checks: true
  },

  header: {
    comment: true
  },

  column: {
    defaultNewColumnType: { type: 'VARCHAR' },
    defaultPrimaryKeyType: { type: 'INTEGER' },
    comment: true,
    settingsButton: true,
    collationPlaceholder: 'e.g. nocase',
    // DuckDB generated columns are always virtual (computed on read).
    generatedColumnTypes: ['VIRTUAL'],
    // Enum names are identifiers and keep their case; uppercasing a loaded `mood` would no longer match it in the editor.
    preserveCustomTypeCase: true,
    supportsArrays: true
  },

  index: {
    // DuckDB indexes (ART) are plain or expression indexes: no partial predicate and no per-column direction.
    partialPredicate: false,
    expressions: true,
    perColumnDirection: false
  },

  foreignKey: {
    // DuckDB enforces NO ACTION and RESTRICT only; CASCADE and SET NULL are parsed but not supported.
    actions: [
      { value: 'NO ACTION', label: 'NO ACTION' },
      { value: 'RESTRICT', label: 'RESTRICT' }
    ],
    crossSchemaReferences: true
  },

  check: {},

  versionGates: {
    checksSupported: () => true,
    generatedColumnsSupported: () => true,
    jsonTypeSupported: () => true,
    partitionsSupported: () => false,
    rlsSupported: () => false,
    brinIndexSupported: () => false
  }
};
