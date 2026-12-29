import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

export const duckdbQueryExecution: CapsInput<'queryExecution'> = {
  rowModel: 'relational',
  queryPlan: { kind: 'statement', prefix: 'EXPLAIN' },
  rowRefetchAfterSave: true,
  pinnedSessionTransactions: true
};
