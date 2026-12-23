import { GENERIC_INSERT_SCRIPT, type DialectResultsUi } from '@host/renderer/dialects';

export const postgresqlResultsUi: DialectResultsUi = {
  planUi: { viewKind: 'json-tree', actions: [] },
  insertScript: GENERIC_INSERT_SCRIPT
};
