import type { DashboardWidget } from '@shared/types/query.types';

/** What is known of the tab a result is in. */
export interface QueryTabLanguage {
  queryMode?: string;
  targetIndex?: string;
}

const LEADING_COMMENTS = /^(?:\s|(?:#|\/\/)[^\n]*|\/\*[\s\S]*?\*\/)*/;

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
  const [before] = LEADING_COMMENTS.exec(query) ?? [''];
  const request = query.slice(before.length);
  const sql = request.startsWith('{')
    ? `${before}POST ${index}/_search\n${request}`
    : before +
      request.replace(
        /^([a-z]+[ \t]+)\/*(?=_search(?:[/?\s]|$))/i,
        (_, method) => `${method}${index}/`
      );
  return { sql, queryMode };
}
