import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

export const mssqlQueryExecution: CapsInput<'queryExecution'> = {
  rowModel: 'relational',
  queryPlan: { kind: 'showplan' },
  rowRefetchAfterSave: true,
  pinnedSessionTransactions: true
};
