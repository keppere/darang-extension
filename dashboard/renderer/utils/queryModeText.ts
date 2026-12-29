import type { WidgetQueryMode } from './dashboard';

export const QUERY_MODE_LABELS: Readonly<Record<WidgetQueryMode, string>> = {
  sql: 'SQL',
  esql: 'ES|QL',
  dsl: 'Query DSL'
};

export const QUERY_MODE_EDITORS: Readonly<
  Record<WidgetQueryMode, { language: string; placeholder: string }>
> = {
  sql: { language: 'sql', placeholder: 'SELECT * FROM table LIMIT 100' },
  esql: { language: 'esql', placeholder: 'FROM index | LIMIT 100' },
  dsl: { language: 'es-dsl', placeholder: 'GET index/_search' }
};
