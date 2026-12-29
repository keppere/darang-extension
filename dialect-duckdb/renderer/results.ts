import { GENERIC_INSERT_SCRIPT, type DialectResultsUi } from '@host/renderer/dialects';
import { nestedValueLiteral } from '@ext/dialect-duckdb/shared';
import { DuckdbQueryPlan, isDuckdbQueryPlan } from './DuckdbQueryPlan';

declare module '@host/renderer/dialects' {
  interface ExtensionPlanViewKinds {
    'duckdb-table': true;
  }
}

export const duckdbResultsUi: DialectResultsUi = {
  planUi: { viewKind: 'duckdb-table', actions: [] },
  planView: {
    matches: fields => isDuckdbQueryPlan(fields, 'duckdb'),
    Component: DuckdbQueryPlan
  },
  insertScript: {
    ...GENERIC_INSERT_SCRIPT,
    literal: (value, type) => nestedValueLiteral(value, type)
  }
};
