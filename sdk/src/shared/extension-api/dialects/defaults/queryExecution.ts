import type { QueryExecutionCapabilities } from '../queryExecution';

export const defaultQueryExecution: QueryExecutionCapabilities = {
  rowModel: 'relational',
  queryModes: ['sql'],
  defaultQueryMode: 'sql',
  queryPlan: { kind: 'none' },
  rowRefetchAfterSave: false,
  resultDatabaseAlias: null,
  pinnedSessionTransactions: false
};
