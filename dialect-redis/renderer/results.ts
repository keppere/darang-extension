import { GENERIC_INSERT_SCRIPT, type DialectResultsUi } from '@host/renderer/dialects';

// Redis has no query plans (queryPlan.kind 'none'). Its own view kind keeps it out of the dialects
// a saved JSON or showplan file is matched against when comparing plans.
declare module '@host/renderer/dialects' {
  interface ExtensionPlanViewKinds {
    'redis-none': true;
  }
}

export const redisResultsUi: DialectResultsUi = {
  planUi: { viewKind: 'redis-none', actions: [] },
  insertScript: GENERIC_INSERT_SCRIPT
};
