import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import type { ColumnTypeCatalog, TypeGroup } from '@host/shared/dialects/tableEditor';
import { parsePostgresFormatType, canonicalizePostgresType } from '../postgresTypeParsing';
import { stripPostgresDefaultCast } from '../postgresDefaultValue';
import { isPostgresFeatureSupported } from '../postgresVersionGates';

// Deliberately excluded from this list (not gaps — these aren't realistic table-column types):
//  - pseudo-types (any, anyarray, anyelement, anyenum, anynonarray, anyrange, cstring, internal,
//    language_handler, opaque, record, trigger, void) — function-signature-only, Postgres itself
//    rejects them as a column type.
//  - the reg* object-identifier subtypes (regclass, regproc, regoper, ...) and the deprecated
//    txid_snapshot/pg_snapshot — technically valid column types, but essentially never used as
//    one; offering them would be picker clutter for ~zero real usage.
//  - jsonpath — a query-expression type, not a realistic column type.
// Enum/composite/domain/range types the user creates via CREATE TYPE are handled separately as
// "custom types" (see customTypes in ColumnGrid.tsx), not part of this builtin list.
const typeGroups: TypeGroup[] = [
  {
    group: 'Integer',
    types: ['SMALLINT', 'INTEGER', 'BIGINT', 'SMALLSERIAL', 'SERIAL', 'BIGSERIAL']
  },
  {
    group: 'Decimal',
    types: ['NUMERIC', 'REAL', 'DOUBLE PRECISION', 'MONEY']
  },
  {
    group: 'String',
    types: ['VARCHAR', 'CHAR', 'TEXT']
  },
  {
    group: 'Date / Time',
    types: ['DATE', 'TIME', 'TIMETZ', 'TIMESTAMP', 'TIMESTAMPTZ', 'INTERVAL']
  },
  {
    group: 'Boolean',
    types: ['BOOLEAN']
  },
  {
    group: 'JSON',
    types: ['JSON', 'JSONB']
  },
  {
    group: 'Binary',
    types: ['BYTEA']
  },
  {
    group: 'Bit String',
    types: ['BIT', 'BIT VARYING']
  },
  {
    group: 'Range',
    types: ['INT4RANGE', 'INT8RANGE', 'NUMRANGE', 'TSRANGE', 'TSTZRANGE', 'DATERANGE']
  },
  {
    group: 'Multirange',
    types: [
      'INT4MULTIRANGE',
      'INT8MULTIRANGE',
      'NUMMULTIRANGE',
      'TSMULTIRANGE',
      'TSTZMULTIRANGE',
      'DATEMULTIRANGE'
    ]
  },
  {
    group: 'Geometric',
    types: ['POINT', 'LINE', 'LSEG', 'BOX', 'PATH', 'POLYGON', 'CIRCLE']
  },
  {
    group: 'Text Search',
    types: ['TSVECTOR', 'TSQUERY']
  },
  {
    group: 'Other',
    types: ['UUID', 'INET', 'CIDR', 'MACADDR', 'MACADDR8', 'XML', 'OID', 'PG_LSN']
  }
];

// format_type() reports these as multi-word strings verbatim (e.g. "double precision",
// "bit varying") — matched case-insensitively against the whole type string, not a parsed
// first word, so multi-word entries work the same as single-word ones.
const withLength = new Set([
  'VARCHAR',
  'CHAR',
  'NUMERIC',
  'TIME',
  'TIMETZ',
  'TIMESTAMP',
  'TIMESTAMPTZ',
  'BIT',
  'BIT VARYING'
]);

const defaultLengths: Record<string, string | undefined> = {
  VARCHAR: '255',
  CHAR: '1',
  NUMERIC: '10,2',
  BIT: '1',
  TIME: '0',
  TIMETZ: '0',
  TIMESTAMP: '0',
  TIMESTAMPTZ: '0'
};

function supportsLength(type: string): boolean {
  return withLength.has(type.toUpperCase());
}

// Postgres has no unsigned numeric types at all.
function supportsUnsigned(): boolean {
  return false;
}

// Types eligible to become (or already are) a SERIAL-backed auto-increment column.
function supportsAutoIncrement(type: string): boolean {
  return ['SMALLINT', 'INTEGER', 'INT', 'BIGINT', 'SMALLSERIAL', 'SERIAL', 'BIGSERIAL'].includes(
    type.toUpperCase()
  );
}

function validateLength(type: string, length?: string): string | null {
  const t = type.toUpperCase();

  if (!supportsLength(t)) return null;

  if (!length || length.trim() === '') return null;

  const val = length.trim();

  if (['VARCHAR', 'CHAR'].includes(t)) {
    if (!/^\d+$/.test(val)) return 'Must be a positive integer';
    if (parseInt(val, 10) <= 0) return 'Must be greater than 0';
  }

  if (t === 'NUMERIC') {
    if (!/^\d+(?:\s*,\s*\d+)?$/.test(val)) {
      return 'Must be M or M,D (e.g. 10 or 10,2)';
    }
    const parts = val.split(',').map(p => parseInt(p.trim(), 10));
    const m = parts[0];
    const d = parts[1];
    if (m < 1) return 'Precision (M) must be at least 1';
    if (d !== undefined && d > m) return 'Scale (D) cannot exceed Precision (M)';
  }

  if (['TIME', 'TIMETZ', 'TIMESTAMP', 'TIMESTAMPTZ'].includes(t)) {
    if (!/^\d+$/.test(val)) return 'Must be an integer';
    const num = parseInt(val, 10);
    if (num < 0 || num > 6) return 'Precision must be between 0 and 6';
  }

  if (['BIT', 'BIT VARYING'].includes(t)) {
    if (!/^\d+$/.test(val)) return 'Must be a positive integer';
    if (parseInt(val, 10) <= 0) return 'Must be greater than 0';
  }

  return null;
}

function parseLoadedType(rawType: string): {
  type: string;
  length?: string;
  isArray?: boolean;
} {
  const parsed = parsePostgresFormatType(rawType);
  return {
    type: canonicalizePostgresType(parsed.baseType),
    length: parsed.length,
    isArray: parsed.isArray
  };
}

export const postgresColumnTypeCatalog: ColumnTypeCatalog = {
  typeGroups,
  supportsLength,
  supportsUnsigned,
  supportsAutoIncrement,
  defaultLengths,
  validateLength,
  parseLoadedType,
  normalizeDefaultValue: stripPostgresDefaultCast
};

export const postgresTableEditorCapabilities: CapsInput<'tableEditor'> = {
  supported: true,
  columnTypes: postgresColumnTypeCatalog,

  tabs: {
    foreignKeys: true,
    checks: true,
    exclusions: true,
    partitions: true,
    rls: true
  },

  header: {
    partitionStrategy: [
      { value: 'RANGE', label: 'RANGE' },
      { value: 'LIST', label: 'LIST' },
      { value: 'HASH', label: 'HASH' }
    ],
    comment: true
  },

  column: {
    defaultNewColumnType: { type: 'VARCHAR', length: '255' },
    defaultPrimaryKeyType: { type: 'INTEGER' },
    comment: true,
    settingsButton: true,
    collationPlaceholder: 'e.g. utf8mb4_unicode_ci',
    generatedColumnTypes: ['STORED'],
    preserveCustomTypeCase: true,
    supportsArrays: true
  },

  index: {
    showTypeSelector: true,
    types: [
      { value: 'BTREE', label: 'BTREE' },
      { value: 'HASH', label: 'HASH' },
      { value: 'GIN', label: 'GIN' },
      { value: 'GIST', label: 'GIST' },
      { value: 'SPGIST', label: 'SPGIST' },
      { value: 'BRIN', label: 'BRIN' }
    ],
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
    defaultAction: 'CASCADE',
    crossSchemaReferences: true
  },

  check: {},

  versionGates: {
    checksSupported: () => true,
    generatedColumnsSupported: serverVersion =>
      isPostgresFeatureSupported('generatedColumns', serverVersion),
    // Postgres has had json/jsonb since 9.2/9.4 — both older than the oldest threshold gated
    // below (9.5), so there's no realistic server this editor talks to that lacks them.
    jsonTypeSupported: () => true,
    partitionsSupported: serverVersion => isPostgresFeatureSupported('partitions', serverVersion),
    rlsSupported: serverVersion => isPostgresFeatureSupported('rls', serverVersion),
    brinIndexSupported: serverVersion => isPostgresFeatureSupported('brinIndex', serverVersion)
  }
};
