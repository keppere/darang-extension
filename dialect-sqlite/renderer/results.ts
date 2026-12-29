import { GENERIC_INSERT_SCRIPT, type DialectResultsUi } from '@host/renderer/dialects';
import { SqliteQueryPlan, isSqliteQueryPlan } from '@ext/dialect-sqlite/renderer/family/planView';
import { sqliteLiteral } from '@ext/dialect-sqlite/shared/family/sqliteValues';

export const sqliteResultsUi: DialectResultsUi = {
  planUi: { viewKind: 'sqlite-table', actions: [] },
  planView: {
    matches: isSqliteQueryPlan,
    Component: SqliteQueryPlan
  },
  insertScript: {
    ...GENERIC_INSERT_SCRIPT,
    literal: (value, type, text) =>
      sqliteLiteral(value) ?? GENERIC_INSERT_SCRIPT.literal(value, type, text)
  }
};
