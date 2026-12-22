import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

declare module '@host/shared/dialects/queryExecution' {
  interface ExtensionQueryModes {
    redis: true;
  }
}

export const redisQueryExecution: CapsInput<'queryExecution'> = {
  rowModel: 'none',
  queryModes: ['redis'],
  defaultQueryMode: 'redis',
  queryPlan: { kind: 'none' }
};
