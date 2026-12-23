import { GENERIC_INSERT_SCRIPT, type DialectResultsUi } from '@host/renderer/dialects';
import { SqliteQueryPlan, isSqliteQueryPlan } from '@ext/dialect-sqlite/renderer/family/planView';

export const d1ResultsUi: DialectResultsUi = {
  planUi: { viewKind: 'sqlite-table', actions: [] },
  planView: {
    matches: isSqliteQueryPlan,
    Component: SqliteQueryPlan
  },
  insertScript: GENERIC_INSERT_SCRIPT
};
