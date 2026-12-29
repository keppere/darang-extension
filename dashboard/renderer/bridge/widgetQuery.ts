import type { DashboardWidget } from '@shared/types/query.types';

/** What is known of the tab a result is in. */
export interface QueryTabLanguage {
  queryMode?: string;
  targetIndex?: string;
}

/**
 * The query of a result as a widget keeps it. A widget has no toolbar, so its language goes with it, and a request that
 * leaves the index to the toolbar gets it written in.
 */
export function widgetQueryOf(
  query: string,
  { queryMode, targetIndex }: QueryTabLanguage
): Pick<DashboardWidget, 'sql' | 'queryMode'> {
  if (queryMode === 'esql') return { sql: query, queryMode };
  if (queryMode !== 'dsl') return { sql: query };
  const index = targetIndex?.trim();
  if (!index) return { sql: query, queryMode };
  const sql = /^\s*\{/.test(query)
    ? `POST ${index}/_search\n${query}`
    : query.replace(
        /^(\s*[a-z]+[ \t]+)\/*(?=_search(?:[/?\s]|$))/i,
        (_, method) => `${method}${index}/`
      );
  return { sql, queryMode };
}
