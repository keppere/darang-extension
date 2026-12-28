import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

export const d1QueryExecution: CapsInput<'queryExecution'> = {
  rowModel: 'relational',
  rowRefetchAfterSave: true,
  queryPlan: { kind: 'statement', prefix: 'EXPLAIN QUERY PLAN' },
  resultDatabaseAlias: 'main'
};
