import type { DialectResultsUi } from '@host/renderer/dialects';
import { SqliteQueryPlan, isSqliteQueryPlan } from '@ext/dialect-sqlite/renderer/family/planView';
import { sqliteInsertScript } from '@ext/dialect-sqlite/renderer/family/insertScript';

export const sqliteResultsUi: DialectResultsUi = {
  planUi: { viewKind: 'sqlite-table', actions: [] },
  planView: {
    matches: isSqliteQueryPlan,
    Component: SqliteQueryPlan
  },
  insertScript: sqliteInsertScript
};
