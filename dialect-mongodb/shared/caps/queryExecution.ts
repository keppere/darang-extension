import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

declare module '@host/shared/dialects/queryExecution' {
  interface ExtensionQueryModes {
    mongo: true;
  }
}

export const mongoQueryExecution: CapsInput<'queryExecution'> = {
  rowModel: 'none',
  queryModes: ['mongo'],
  defaultQueryMode: 'mongo'
};
