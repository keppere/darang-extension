import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import type { ColumnTypeCatalog, TypeGroup } from '@host/shared/dialects/tableEditor';

// Elasticsearch has no table-DDL editor UI, so this capability object is intentionally minimal
// so the capability map stays total.

const typeGroups: TypeGroup[] = [
  {
    group: 'Common Types',
    types: ['text', 'keyword', 'integer', 'long', 'float', 'double', 'boolean', 'date']
  }
];

function supportsLength(): boolean {
  return false;
}

function supportsUnsigned(): boolean {
  return false;
}

function supportsAutoIncrement(): boolean {
  return false;
}

function validateLength(): string | null {
  return null;
}

export const elasticsearchColumnTypeCatalog: ColumnTypeCatalog = {
  typeGroups,
  supportsLength,
  supportsUnsigned,
  supportsAutoIncrement,
  defaultLengths: {},
  validateLength
};

export const elasticsearchTableEditorCapabilities: CapsInput<'tableEditor'> = {
  columnTypes: elasticsearchColumnTypeCatalog,

  tabs: {},

  header: {},

  column: {
    defaultNewColumnType: { type: 'keyword' },
    defaultPrimaryKeyType: { type: 'keyword' }
  },

  index: {},

  foreignKey: {},

  check: {},

  versionGates: {
    checksSupported: () => false,
    generatedColumnsSupported: () => false,
    jsonTypeSupported: () => false,
    partitionsSupported: () => false,
    rlsSupported: () => false,
    brinIndexSupported: () => false
  }
};
