import type { ColumnTypeCatalog, TableEditorCapabilities, TypeGroup } from '../tableEditor';

const typeGroups: TypeGroup[] = [
  {
    group: 'Numeric',
    types: ['SMALLINT', 'INTEGER', 'BIGINT', 'NUMERIC', 'DECIMAL', 'REAL', 'DOUBLE PRECISION']
  },
  {
    group: 'Character',
    types: ['CHAR', 'CHARACTER', 'VARCHAR', 'CHARACTER VARYING', 'CLOB']
  },
  {
    group: 'Date / Time',
    types: ['DATE', 'TIME', 'TIMESTAMP', 'INTERVAL']
  },
  {
    group: 'Boolean',
    types: ['BOOLEAN']
  },
  {
    group: 'Binary',
    types: ['BLOB', 'BIT', 'BIT VARYING']
  }
];

export const defaultColumnTypeCatalog: ColumnTypeCatalog = {
  typeGroups,
  supportsLength: () => false,
  supportsUnsigned: () => false,
  supportsAutoIncrement: () => false,
  defaultLengths: {},
  validateLength: () => null
};

export const defaultTableEditorCapabilities: TableEditorCapabilities = {
  supported: false,
  columnTypes: defaultColumnTypeCatalog,
  tabs: {
    foreignKeys: false,
    checks: false,
    exclusions: false,
    partitions: false,
    rls: false
  },
  header: {
    engine: null,
    charset: null,
    rowFormat: null,
    partitionStrategy: null,
    autoIncrementStart: false,
    comment: false,
    withoutRowid: false,
    strict: false
  },
  column: {
    defaultNewColumnType: { type: 'VARCHAR', length: '255' },
    defaultPrimaryKeyType: { type: 'INTEGER' },
    dragReorder: false,
    unsigned: false,
    comment: false,
    settingsButton: false,
    collationPlaceholder: '',
    generatedColumnTypes: [],
    preserveCustomTypeCase: false,
    supportsArrays: false
  },
  index: {
    showTypeSelector: false,
    types: []
  },
  foreignKey: {
    actions: [],
    defaultAction: 'NO ACTION',
    crossSchemaReferences: false
  },
  check: {
    showEnforcedToggle: false
  },
  versionGates: {
    checksSupported: () => false,
    generatedColumnsSupported: () => false,
    jsonTypeSupported: () => false,
    partitionsSupported: () => false,
    rlsSupported: () => false,
    brinIndexSupported: () => false
  }
};
