import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

declare module '@host/shared/dialects/queryExecution' {
  interface ExtensionQueryModes {
    dsl: true;
    esql: true;
  }
}

export const elasticsearchQueryExecution: CapsInput<'queryExecution'> = {
  rowModel: 'document',
  queryModes: ['sql', 'esql', 'dsl'],
  queryPlan: { kind: 'statement', prefix: 'EXPLAIN' }
};
