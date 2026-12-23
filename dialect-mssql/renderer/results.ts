import type { DialectResultsUi } from '@host/renderer/dialects';
import { mssqlInsertScript } from './insertScript';

export const mssqlResultsUi: DialectResultsUi = {
  planUi: { viewKind: 'showplan-xml', actions: ['estimated', 'actual'] },
  insertScript: mssqlInsertScript
};
