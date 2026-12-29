import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import type { ColumnTypeCatalog, TypeGroup } from '@host/shared/dialects/tableEditor';
import { baseTypeName, parseMysqlColumnType } from '../mysqlColumnDdl';
import { isMySQLFeatureSupported } from '../versionGates';

const typeGroups: TypeGroup[] = [
  {
    group: 'Integer',
    types: ['TINYINT', 'SMALLINT', 'MEDIUMINT', 'INT', 'BIGINT']
  },
  {
    group: 'Decimal',
    types: ['FLOAT', 'DOUBLE', 'DECIMAL', 'NUMERIC']
  },
  {
    group: 'String',
    types: ['CHAR', 'VARCHAR', 'TINYTEXT', 'TEXT', 'MEDIUMTEXT', 'LONGTEXT']
  },
  {
    group: 'Binary',
    types: ['BINARY', 'VARBINARY', 'TINYBLOB', 'BLOB', 'MEDIUMBLOB', 'LONGBLOB']
  },
  {
    group: 'Date / Time',
    types: ['DATE', 'TIME', 'DATETIME', 'TIMESTAMP', 'YEAR']
  },
  {
    group: 'Spatial',
    types: [
      'GEOMETRY',
      'POINT',
      'LINESTRING',
      'POLYGON',
      'MULTIPOINT',
      'MULTILINESTRING',
      'MULTIPOLYGON',
      'GEOMETRYCOLLECTION'
    ]
  },
  {
    group: 'Other',
    types: ['JSON', 'ENUM', 'SET', 'BIT', 'BOOLEAN']
  }
];

const withLength = new Set([
  // TINYINT keeps a length so the idiomatic `TINYINT(1)` boolean round-trips.
  // The other integer display widths were deprecated in MySQL 8.0.17 and 8.4
  // never reports them, so the editor no longer offers them.
  'TINYINT',
  'FLOAT',
  'DOUBLE',
  'DECIMAL',
  'NUMERIC',
  'CHAR',
  'VARCHAR',
  'BINARY',
  'VARBINARY',
  'DATETIME', // fractional-seconds precision, 0–6
  'TIMESTAMP',
  'TIME',
  'BIT',
  'ENUM',
  'SET'
]);

const defaultLengths: Record<string, string | undefined> = {
  VARCHAR: '255',
  CHAR: '1',
  VARBINARY: '255',
  BINARY: '1',
  DECIMAL: '10,2',
  NUMERIC: '10,2',
  FLOAT: '10,2',
  DOUBLE: '10,2',
  TINYINT: '1',
  BIT: '1',
  ENUM: "'value1','value2'",
  SET: "'value1','value2'"
};

function supportsLength(type: string): boolean {
  return withLength.has(baseTypeName(type));
}

function supportsUnsigned(type: string): boolean {
  return [
    'TINYINT',
    'SMALLINT',
    'MEDIUMINT',
    'INT',
    'BIGINT',
    'FLOAT',
    'DOUBLE',
    'DECIMAL',
    'NUMERIC'
  ].includes(baseTypeName(type));
}

function supportsAutoIncrement(type: string): boolean {
  return ['TINYINT', 'SMALLINT', 'MEDIUMINT', 'INT', 'INTEGER', 'BIGINT'].includes(
    baseTypeName(type)
  );
}

function validateLength(type: string, length?: string): string | null {
  const t = baseTypeName(type);

  if (!supportsLength(t)) return null;

  if (!length || length.trim() === '') {
    if (['VARCHAR', 'VARBINARY'].includes(t)) return 'Length is required';
    return null;
  }

  const val = length.trim();

  if (['VARCHAR', 'VARBINARY'].includes(t)) {
    if (!/^\d+$/.test(val)) return 'Must be a positive integer';
    const num = parseInt(val, 10);
    if (num <= 0) return 'Must be greater than 0';
    if (num > 65535) return 'Max length is 65535';
  }

  if (['CHAR', 'BINARY'].includes(t)) {
    if (!/^\d+$/.test(val)) return 'Must be a positive integer';
    const num = parseInt(val, 10);
    if (num <= 0) return 'Must be greater than 0';
    if (num > 255) return 'Max length is 255';
  }

  if (['TINYINT', 'SMALLINT', 'MEDIUMINT', 'INT', 'BIGINT'].includes(t)) {
    if (!/^\d+$/.test(val)) return 'Must be a positive integer';
    const num = parseInt(val, 10);
    if (num <= 0) return 'Must be greater than 0';
    if (t === 'TINYINT' && num > 4) return 'TINYINT display width max is 4';
    if (num > 255) return 'Display width max is 255';
  }

  if (['DECIMAL', 'NUMERIC', 'FLOAT', 'DOUBLE'].includes(t)) {
    if (!/^\d+(?:\s*,\s*\d+)?$/.test(val)) {
      return 'Must be M or M,D (e.g. 10 or 10,2)';
    }
    const parts = val.split(',').map(p => parseInt(p.trim(), 10));
    const m = parts[0];
    const d = parts[1];

    if (m < 1 || m > 65) return 'Precision (M) must be between 1 and 65';
    if (d !== undefined) {
      if (d < 0 || d > 30) return 'Scale (D) must be between 0 and 30';
      if (d > m) return 'Scale (D) cannot exceed Precision (M)';
    }
  }

  if (['DATETIME', 'TIMESTAMP', 'TIME'].includes(t)) {
    if (!/^\d+$/.test(val)) return 'Must be an integer';
    const num = parseInt(val, 10);
    if (num < 0 || num > 6) return 'FSP must be between 0 and 6';
  }

  if (t === 'BIT') {
    if (!/^\d+$/.test(val)) return 'Must be an integer';
    const num = parseInt(val, 10);
    if (num < 1 || num > 64) return 'BIT length must be between 1 and 64';
  }

  if (['ENUM', 'SET'].includes(t)) {
    if (!/^'(?:[^'\\]|''|\\.)*'(?:\s*,\s*'(?:[^'\\]|''|\\.)*')*$/s.test(val)) {
      return "Format must be single-quoted values, e.g. 'A','B','C'";
    }
  }

  return null;
}

export const mysqlColumnTypeCatalog: ColumnTypeCatalog = {
  typeGroups,
  supportsLength,
  supportsUnsigned,
  supportsAutoIncrement,
  defaultLengths,
  validateLength,
  parseLoadedType: parseMysqlColumnType
};

export const mysqlTableEditorCapabilities: CapsInput<'tableEditor'> = {
  supported: true,
  columnTypes: mysqlColumnTypeCatalog,

  tabs: {
    foreignKeys: true,
    checks: true,
    partitions: true
  },

  header: {
    engine: [
      { value: 'InnoDB', label: 'InnoDB' },
      { value: 'MyISAM', label: 'MyISAM' },
      { value: 'MEMORY', label: 'MEMORY' },
      { value: 'ARCHIVE', label: 'ARCHIVE' },
      { value: 'CSV', label: 'CSV' }
    ],
    charset: [
      { value: 'utf8mb4', label: 'utf8mb4' },
      { value: 'utf8', label: 'utf8' },
      { value: 'latin1', label: 'latin1' },
      { value: 'ascii', label: 'ascii' }
    ],
    rowFormat: [
      { value: 'DYNAMIC', label: 'Dynamic' },
      { value: 'FIXED', label: 'Fixed' },
      { value: 'COMPACT', label: 'Compact' },
      { value: 'COMPRESSED', label: 'Compressed' },
      { value: 'REDUNDANT', label: 'Redundant' },
      { value: 'PAGE', label: 'Page' }
    ],
    autoIncrementStart: true,
    comment: true
  },

  column: {
    defaultNewColumnType: { type: 'VARCHAR', length: '255' },
    defaultPrimaryKeyType: { type: 'INT' },
    dragReorder: true,
    unsigned: true,
    comment: true,
    settingsButton: true,
    collationPlaceholder: 'e.g. utf8mb4_unicode_ci',
    generatedColumnTypes: ['VIRTUAL', 'STORED'],
    spatialSrid: true,
    notNullMayRewriteNulls: true
  },

  index: {
    showTypeSelector: true,
    types: [
      { value: 'BTREE', label: 'BTREE' },
      { value: 'HASH', label: 'HASH' },
      { value: 'FULLTEXT', label: 'FULLTEXT' },
      { value: 'SPATIAL', label: 'SPATIAL' }
    ],
    perColumnPrefixLength: true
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

  check: {
    showEnforcedToggle: true
  },

  versionGates: {
    checksSupported: serverVersion => isMySQLFeatureSupported('checkConstraints', serverVersion),
    checkConstraintsEnforcementSupported: serverVersion =>
      isMySQLFeatureSupported('checkConstraintsEnforcement', serverVersion),
    spatialSridSupported: serverVersion =>
      isMySQLFeatureSupported('spatialSridSupported', serverVersion),
    generatedColumnsSupported: serverVersion =>
      isMySQLFeatureSupported('generatedColumns', serverVersion),
    jsonTypeSupported: serverVersion => isMySQLFeatureSupported('jsonType', serverVersion),
    // MySQL has had table partitioning since 5.1; the Partitions tab still only appears
    // for a table that is actually partitioned (partitionInfo.isPartitioned). RLS/BRIN
    // are Postgres-only — always-true here is inert since tabs.rls / BRIN aren't offered.
    partitionsSupported: () => true,
    rlsSupported: () => true,
    brinIndexSupported: () => true
  }
};
