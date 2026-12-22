import { GENERIC_INSERT_SCRIPT, type DialectResultsUi } from '@host/renderer/dialects';

declare module '@host/renderer/dialects' {
  interface ExtensionPlanViewKinds {
    'dsl-translation': true;
  }
}

export const elasticsearchResultsUi: DialectResultsUi = {
  planUi: { viewKind: 'dsl-translation', actions: [] },
  insertScript: GENERIC_INSERT_SCRIPT
};
