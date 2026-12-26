import type { DialectId } from '@shared/types/connection.types';
import type { QueryExecutionCapabilities } from './types';
import { dialectCaps } from '@host/shared/dialects/registry';

export function getQueryExecutionCapabilities(dialect: DialectId): QueryExecutionCapabilities {
  return dialectCaps(dialect, 'queryExecution');
}

/** Whether its connections can be asked in SQL, whatever else they take. */
export function isQueriedInSql(dialect: DialectId): boolean {
  return dialectCaps(dialect, 'queryExecution').queryModes.includes('sql');
}

/** Whether a query tab or widget lets the person pick how its text is interpreted (e.g. a search engine). */
export function offersQueryModeChoice(dialect: DialectId): boolean {
  return dialectCaps(dialect, 'queryExecution').queryModes.length > 1;
}
