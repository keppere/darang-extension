import type { DialectResultsUi } from '@host/renderer/dialects';
import { sqliteInsertScript } from '@ext/dialect-sqlite/renderer/family/insertScript';
import { SqliteQueryPlan, isSqliteQueryPlan } from '@ext/dialect-sqlite/renderer/family/planView';

export const d1ResultsUi: DialectResultsUi = {
  planUi: { viewKind: 'sqlite-table', actions: [] },
  planView: {
    matches: isSqliteQueryPlan,
    Component: SqliteQueryPlan
  },
  insertScript: sqliteInsertScript
};
