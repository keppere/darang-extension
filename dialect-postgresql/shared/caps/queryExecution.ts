import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

export const postgresqlQueryExecution: CapsInput<'queryExecution'> = {
  rowModel: 'relational',
  rowRefetchAfterSave: true,
  queryPlan: { kind: 'statement', prefix: 'EXPLAIN' }
};
