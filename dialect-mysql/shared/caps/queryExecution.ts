import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

export const mysqlQueryExecution: CapsInput<'queryExecution'> = {
  rowModel: 'relational',
  queryPlan: { kind: 'statement', prefix: 'EXPLAIN' }
};
