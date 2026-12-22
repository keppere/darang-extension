import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import type { ColumnTypeCatalog, TypeGroup } from '@host/shared/dialects/tableEditor';
import { mssqlVersionGates } from '../mssqlVersionGates';
import { indexIsDefinable } from '../mssqlDdl';

const typeGroups: TypeGroup[] = [
  {
    group: 'Exact Numerics',
    types: [
      'BIT',
      'TINYINT',
      'SMALLINT',
      'INT',
      'BIGINT',
      'DECIMAL',
      'NUMERIC',
      'MONEY',
      'SMALLMONEY'
    ]
  },
  {
    group: 'Approximate Numerics',
    types: ['FLOAT', 'REAL']
  },
  {
    group: 'Date / Time',
    types: ['DATE', 'TIME', 'DATETIME2', 'DATETIMEOFFSET', 'DATETIME', 'SMALLDATETIME']
  },
  {
    group: 'Strings',
    types: ['CHAR', 'VARCHAR', 'NCHAR', 'NVARCHAR', 'TEXT', 'NTEXT']
  },
  {
    group: 'Binary',
    types: ['BINARY', 'VARBINARY', 'IMAGE']
  },
  {
    group: 'Other',
    types: [
      'UNIQUEIDENTIFIER',
      'XML',
      'SQL_VARIANT',
      'ROWVERSION',
      'HIERARCHYID',
      'GEOGRAPHY',
      'GEOMETRY',
      'JSON',
      'VECTOR'
    ]
  }
];

const withLength = new Set([
  'CHAR',
  'VARCHAR',
  'NCHAR',
  'NVARCHAR',
  'BINARY',
  'VARBINARY',
  'DECIMAL',
  'NUMERIC',
  'DATETIME2',
  'DATETIMEOFFSET',
  'TIME',
  'FLOAT'
]);

const defaultLengths: Record<string, string | undefined> = {
  NVARCHAR: '255',
  VARCHAR: '255',
  NCHAR: '1',
  CHAR: '1',
  DECIMAL: '18,0',
  NUMERIC: '18,0',
  DATETIME2: '7',
  DATETIMEOFFSET: '7',
  TIME: '7'
};

function supportsLength(type: string): boolean {
  return withLength.has(type.toUpperCase());
}

function supportsUnsigned(): boolean {
  return false;
}

function supportsAutoIncrement(type: string): boolean {
  return ['TINYINT', 'SMALLINT', 'INT', 'BIGINT', 'DECIMAL', 'NUMERIC'].includes(
    type.toUpperCase()
  );
}

function validateLength(type: string, length?: string): string | null {
  const t = type.toUpperCase();
  if (!supportsLength(t)) return null;
  if (!length || length.trim() === '') {
    if (['VARCHAR', 'NVARCHAR', 'VARBINARY'].includes(t)) {
      return 'Length is required';
    }
    return null;
  }

  const val = length.trim().toUpperCase();

  if (t === 'NVARCHAR') {
    if (val === 'MAX') return null;
    if (!/^\d+$/.test(val)) return 'Must be a positive integer or MAX';
    const n = parseInt(val, 10);
    if (n <= 0) return 'Must be greater than 0';
    if (n > 4000) return 'NVARCHAR length cannot exceed 4000 (use MAX for larger)';
  }

  if (t === 'NCHAR') {
    if (!/^\d+$/.test(val)) return 'Must be a positive integer';
    const n = parseInt(val, 10);
    if (n <= 0) return 'Must be greater than 0';
    if (n > 4000) return 'NCHAR length cannot exceed 4000';
  }

  if (t === 'VARCHAR' || t === 'VARBINARY') {
    if (val === 'MAX') return null;
    if (!/^\d+$/.test(val)) return 'Must be a positive integer or MAX';
    const n = parseInt(val, 10);
    if (n <= 0) return 'Must be greater than 0';
    if (n > 8000) return `${t} length cannot exceed 8000 (use MAX for larger)`;
  }

  if (t === 'CHAR' || t === 'BINARY') {
    if (!/^\d+$/.test(val)) return 'Must be a positive integer';
    const n = parseInt(val, 10);
    if (n <= 0) return 'Must be greater than 0';
    if (n > 8000) return `${t} length cannot exceed 8000`;
  }

  if (t === 'DECIMAL' || t === 'NUMERIC') {
    if (!/^\d+(?:\s*,\s*\d+)?$/.test(val)) {
      return 'Must be P or P,S (e.g. 18 or 18,0)';
    }
    const parts = val.split(',').map(p => parseInt(p.trim(), 10));
    const p = parts[0];
    const s = parts[1];
    if (p < 1 || p > 38) return 'Precision must be between 1 and 38';
    if (s !== undefined && (s < 0 || s > p)) return 'Scale cannot exceed precision';
  }

  if (['DATETIME2', 'DATETIMEOFFSET', 'TIME'].includes(t)) {
    if (!/^\d+$/.test(val)) return 'Scale must be an integer';
    const scale = parseInt(val, 10);
    if (scale < 0 || scale > 7) return 'Scale must be between 0 and 7';
  }

  if (t === 'FLOAT') {
    if (!/^\d+$/.test(val)) return 'Precision must be an integer';
    const p = parseInt(val, 10);
    if (p < 1 || p > 53) return 'Precision must be between 1 and 53';
  }

  return null;
}

export function parseLoadedType(rawType: string): {
  type: string;
  length?: string;
} {
  const clean = rawType.trim();
  const match = clean.match(/^(.*?)\(([^)]+)\)\s*$/);
  if (match) {
    const baseType = match[1].trim().toUpperCase();
    const length = match[2].trim().toUpperCase();
    return { type: baseType, length };
  }
  return { type: clean.toUpperCase() };
}

export const mssqlColumnTypeCatalog: ColumnTypeCatalog = {
  typeGroups,
  supportsLength,
  supportsUnsigned,
  supportsAutoIncrement,
  defaultLengths,
  validateLength,
  parseLoadedType
};

export const mssqlTableEditorCapabilities: CapsInput<'tableEditor'> = {
  supported: true,
  columnTypes: mssqlColumnTypeCatalog,
  isIndexDefinable: indexIsDefinable,

  tabs: {
    foreignKeys: true,
    checks: true
  },

  header: {
    comment: true
  },

  column: {
    defaultNewColumnType: { type: 'NVARCHAR', length: '255' },
    defaultPrimaryKeyType: { type: 'INT' },
    comment: true,
    settingsButton: true,
    collationPlaceholder: 'e.g. utf8mb4_unicode_ci',
    generatedColumnTypes: ['VIRTUAL', 'STORED']
  },

  index: {
    showTypeSelector: true,
    types: [
      { value: 'NONCLUSTERED', label: 'NONCLUSTERED' },
      { value: 'CLUSTERED', label: 'CLUSTERED' },
      { value: 'NONCLUSTERED COLUMNSTORE', label: 'NONCLUSTERED COLUMNSTORE' },
      { value: 'CLUSTERED COLUMNSTORE', label: 'CLUSTERED COLUMNSTORE' }
    ],
    partialPredicate: true,
    perColumnDirection: true,
    includeColumns: true
  },

  foreignKey: {
    actions: [
      { value: 'NO ACTION', label: 'NO ACTION' },
      { value: 'CASCADE', label: 'CASCADE' },
      { value: 'SET NULL', label: 'SET NULL' },
      { value: 'SET DEFAULT', label: 'SET DEFAULT' }
    ],
    crossSchemaReferences: true
  },

  check: {},

  versionGates: {
    checksSupported: () => true,
    generatedColumnsSupported: () => true,
    jsonTypeSupported: serverVersion =>
      !serverVersion || mssqlVersionGates.supportsJsonType(serverVersion),
    vectorTypeSupported: serverVersion =>
      !serverVersion || mssqlVersionGates.supportsVectorType(serverVersion),
    partitionsSupported: () => false,
    rlsSupported: () => false,
    brinIndexSupported: () => false
  }
};
