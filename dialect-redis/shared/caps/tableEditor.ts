import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import type { ColumnTypeCatalog } from '@host/shared/dialects/tableEditor';

const redisColumnTypeCatalog: ColumnTypeCatalog = {
  typeGroups: [
    { group: 'Redis Value Types', types: ['string', 'hash', 'list', 'set', 'zset', 'stream'] }
  ],
  supportsLength: () => false,
  supportsUnsigned: () => false,
  supportsAutoIncrement: () => false,
  defaultLengths: {},
  validateLength: () => null
};

export const redisTableEditorCapabilities: CapsInput<'tableEditor'> = {
  columnTypes: redisColumnTypeCatalog,
  tabs: {},
  header: {},
  column: {
    defaultNewColumnType: { type: 'string' },
    defaultPrimaryKeyType: { type: 'string' }
  },
  index: { showTypeSelector: false, types: [] },
  foreignKey: { actions: [], defaultAction: 'NO ACTION', crossSchemaReferences: false },
  check: { showEnforcedToggle: false },
  versionGates: {
    checksSupported: () => false,
    generatedColumnsSupported: () => false,
    jsonTypeSupported: () => false,
    partitionsSupported: () => false,
    rlsSupported: () => false,
    brinIndexSupported: () => false
  }
};
