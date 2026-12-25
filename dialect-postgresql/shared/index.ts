import { defineDialectCore } from '@host/shared/dialects';
import { manifest } from '../manifest';
import { GENERIC_SQL_VALUE_STRATEGY, type DialectCore } from '@host/shared/dialects';
import { postgresConnectionCapabilities } from './caps/connection';
import { postgresqlConnectionDefaults } from './caps/connectionDefaults';
import { postgresExportCapabilities } from './caps/export';
import { postgresIntrospectionLog } from './caps/introspectionLog';
import { postgresqlQueryExecution } from './caps/queryExecution';
import { postgresSchemaCapabilities } from './caps/schema';
import { postgresSqlSyntaxCapabilities } from './caps/sqlSyntax';
import { postgresTableEditorCapabilities } from './caps/tableEditor';
import { postgresqlTerminology } from './caps/terminology';
import { postgresTriggerEditorCapabilities } from './caps/triggerEditor';
import { postgresViewEditorCapabilities } from './caps/viewEditor';
import { buildPostgresPreviewSQL } from './postgresSqlBuilder';

/** The column types the table editor's type box suggests before the server's own list has loaded. */
export const POSTGRES_TYPE_KEYWORDS: readonly string[] = [
  'integer',
  'character varying',
  'text',
  'timestamp without time zone',
  'timestamp with time zone',
  'boolean',
  'smallint',
  'bigint',
  'numeric',
  'real',
  'double precision',
  'jsonb',
  'date',
  'time without time zone',
  'uuid',
  'bytea',
  'cidr',
  'inet',
  'macaddr',
  'json',
  'xml'
];

export const postgresqlCore: DialectCore<'postgresql'> = defineDialectCore<'postgresql'>({
  manifest,
  id: 'postgresql',
  caps: {
    connection: postgresConnectionCapabilities,
    connectionDefaults: postgresqlConnectionDefaults,
    schema: postgresSchemaCapabilities,
    sqlSyntax: postgresSqlSyntaxCapabilities,
    tableEditor: postgresTableEditorCapabilities,
    triggerEditor: postgresTriggerEditorCapabilities,
    viewEditor: postgresViewEditorCapabilities,
    export: postgresExportCapabilities,
    terminology: postgresqlTerminology,
    queryExecution: postgresqlQueryExecution,
    introspectionLog: postgresIntrospectionLog
  },
  sqlValue: {
    ...GENERIC_SQL_VALUE_STRATEGY,
    isArrayColumnType: columnType => columnType.includes('[]') || columnType.startsWith('_')
  },
  previewBuilders: (def, mode, initial) => buildPostgresPreviewSQL(def, mode, initial),
  typeKeywords: POSTGRES_TYPE_KEYWORDS,
  isPrimaryIndex: index => index.name.endsWith('_pkey'),
  classifyConnectError: ({ code, message }) => {
    if (code === '3D000' || /database "[^"]*" does not exist/i.test(message)) return 'database';
    // `28000` too: the server wants a certificate, not another password.
    if (/client certificate/i.test(message)) return 'tls';
    if (code === '28P01' || code === '28000' || /password authentication failed/i.test(message)) {
      return 'login';
    }
    return undefined;
  },
  order: { navigator: 10, picker: 10, settings: 10 },
  settingsPage: {
    intro:
      'Defaults for new PostgreSQL connections. A saved connection keeps its own values, and each connection can still override these in its own dialog.',
    terms: ['postgres', 'pg']
  },
  connectionInput: {
    uriSchemes: ['postgres'],
    describeDetected: ({ host, port, database }) =>
      `PostgreSQL on ${host}${port ? `:${port}` : ''}${database ? `, database ${database}` : ''}`
  }
});
