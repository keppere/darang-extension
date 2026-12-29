import { defineDialectCore } from '@host/shared/dialects';
import { manifest } from '../manifest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import {
  GENERIC_SQL_VALUE_STRATEGY,
  quoteDoubleQuoted,
  type DialectCore
} from '@host/shared/dialects';
import { SHOW_STATEMENT_INTROSPECTION_LOG } from '@host/shared/dialects/introspectionLog';
import { elasticsearchConnectionCapabilities } from './caps/connection';
import { elasticsearchConnectionDefaults } from './caps/connectionDefaults';
import { elasticsearchExportCapabilities } from './caps/export';
import { elasticsearchQueryExecution } from './caps/queryExecution';
import { elasticsearchSchemaCapabilities } from './caps/schema';
import { elasticsearchSqlSyntaxCapabilities } from './caps/sqlSyntax';
import { elasticsearchTableEditorCapabilities } from './caps/tableEditor';
import { elasticsearchTerminology } from './caps/terminology';
import { elasticsearchTriggerEditorCapabilities } from './caps/triggerEditor';
import { elasticsearchViewEditorCapabilities } from './caps/viewEditor';
import { assessDslReadOnly } from './dslReadOnlyGuard';
import { assessEsqlReadOnly } from './esqlReadOnlyGuard';

/** The field types the table editor's type box suggests before the cluster's own mapping has loaded. */
export const ELASTICSEARCH_TYPE_KEYWORDS: readonly string[] = [
  'text',
  'keyword',
  'long',
  'integer',
  'short',
  'byte',
  'double',
  'float',
  'date',
  'boolean',
  'object',
  'nested',
  'geo_point',
  'ip'
];

export const elasticsearchCore: DialectCore<'elasticsearch'> = defineDialectCore<'elasticsearch'>({
  manifest,
  id: 'elasticsearch',
  caps: {
    connection: elasticsearchConnectionCapabilities,
    connectionDefaults: elasticsearchConnectionDefaults,
    schema: elasticsearchSchemaCapabilities,
    sqlSyntax: elasticsearchSqlSyntaxCapabilities,
    tableEditor: elasticsearchTableEditorCapabilities,
    triggerEditor: elasticsearchTriggerEditorCapabilities,
    viewEditor: elasticsearchViewEditorCapabilities,
    export: elasticsearchExportCapabilities,
    terminology: elasticsearchTerminology,
    queryExecution: elasticsearchQueryExecution,
    // No catalogue queries: the log keeps the `SHOW …` form it always had.
    introspectionLog: SHOW_STATEMENT_INTROSPECTION_LOG
  },
  sqlValue: GENERIC_SQL_VALUE_STRATEGY,
  // An index has no table editor, so nothing shows this preview: the bare statement keeps the field total.
  previewBuilders: def => `CREATE TABLE ${quoteDoubleQuoted(def.name || 'table_name')} ();`,
  typeKeywords: ELASTICSEARCH_TYPE_KEYWORDS,
  isPrimaryIndex: () => false,
  order: { navigator: 60, picker: 50, settings: 60 },
  settingsPage: {
    intro:
      'Defaults for new Elasticsearch connections. A saved connection keeps its own values, and each connection can still override these in its own dialog.',
    terms: ['elastic', 'dsl', 'esql', 'es|ql']
  },
  connectionInput: {
    detectPaste: raw => (/^https?:\/\//i.test(raw) ? parseHttpAddress(raw) : null),
    describeDetected: ({ host, port, database }) =>
      `Elasticsearch on ${host}${port ? `:${port}` : ''}${database ? `, database ${database}` : ''}`
  },
  readOnlyGuard: (query, mode) => {
    if (mode === 'esql') return assessEsqlReadOnly(query, 'elasticsearch');
    return mode === 'dsl' ? assessDslReadOnly(query) : undefined;
  },
  queryModeLineCommentPrefixes: { esql: ['//'] },
  parameterlessQueryModes: ['dsl']
});

function parseHttpAddress(raw: string): Partial<ConnectionConfig> | null {
  try {
    const url = new URL(raw);
    if (!url.hostname) return null;
    const https = url.protocol === 'https:';
    return {
      host: url.hostname,
      port: url.port ? parseInt(url.port, 10) : 9200,
      user: url.username ? decodeURIComponent(url.username) : '',
      password: url.password ? decodeURIComponent(url.password) : '',
      sslConfig: { mode: https ? 'require' : 'disable' }
    };
  } catch {
    return null;
  }
}
