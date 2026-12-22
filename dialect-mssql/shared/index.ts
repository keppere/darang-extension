import { defineDialectCore } from '@host/shared/dialects';
import { manifest } from '../manifest';
import type { DialectCore } from '@host/shared/dialects';
import { buildMssqlPreviewSQL } from '@ext/dialect-mssql/shared/mssqlDdl';
import { mssqlValueStrategy } from './mssqlValueStrategy';
import { mssqlConnectionCapabilities } from './caps/connection';
import { mssqlConnectionDefaults } from './caps/connectionDefaults';
import { mssqlExportCapabilities } from './caps/export';
import { mssqlIntrospectionLog } from './caps/introspectionLog';
import { mssqlQueryExecution } from './caps/queryExecution';
import { mssqlSchemaCapabilities } from './caps/schema';
import { mssqlSqlSyntaxCapabilities } from './caps/sqlSyntax';
import { mssqlTableEditorCapabilities } from './caps/tableEditor';
import { mssqlTerminology } from './caps/terminology';
import { mssqlTriggerEditorCapabilities } from './caps/triggerEditor';
import { mssqlViewEditorCapabilities } from './caps/viewEditor';
import { parseSqlServerConnectionString } from './connectionStrings';

/** The column types the table editor's type box suggests before the server's own list has loaded. */
export const MSSQL_TYPE_KEYWORDS: readonly string[] = [
  'BIGINT',
  'BINARY',
  'BIT',
  'CHAR',
  'DATE',
  'DATETIME',
  'DATETIME2',
  'DATETIMEOFFSET',
  'DECIMAL',
  'FLOAT',
  'IMAGE',
  'INT',
  'MONEY',
  'NCHAR',
  'NTEXT',
  'NUMERIC',
  'NVARCHAR',
  'REAL',
  'ROWVERSION',
  'SMALLDATETIME',
  'SMALLINT',
  'SMALLMONEY',
  'TEXT',
  'TIME',
  'TINYINT',
  'UNIQUEIDENTIFIER',
  'VARBINARY',
  'VARCHAR',
  'XML',
  'JSON',
  'VECTOR'
];

export const mssqlCore: DialectCore<'mssql'> = defineDialectCore<'mssql'>({
  manifest,
  id: 'mssql',
  caps: {
    connection: mssqlConnectionCapabilities,
    connectionDefaults: mssqlConnectionDefaults,
    schema: mssqlSchemaCapabilities,
    sqlSyntax: mssqlSqlSyntaxCapabilities,
    tableEditor: mssqlTableEditorCapabilities,
    triggerEditor: mssqlTriggerEditorCapabilities,
    viewEditor: mssqlViewEditorCapabilities,
    export: mssqlExportCapabilities,
    terminology: mssqlTerminology,
    queryExecution: mssqlQueryExecution,
    introspectionLog: mssqlIntrospectionLog
  },
  sqlValue: mssqlValueStrategy,
  previewBuilders: (def, mode, initial, schema) => buildMssqlPreviewSQL(def, mode, initial, schema),
  typeKeywords: MSSQL_TYPE_KEYWORDS,
  isPrimaryIndex: index => index.isPrimaryKey ?? index.name.startsWith('PK__'),
  classifyConnectError: ({ code, message }) => {
    if (
      code === 'ESOCKET' ||
      code === 'ETIMEOUT' ||
      code === 'EINSTLOOKUP' ||
      code === '40615' ||
      code === 'MSSQL_40615' ||
      /40615|Client with IP address.*is not allowed/i.test(message)
    ) {
      return 'connect';
    }
    if (
      code === '4060' ||
      code === '911' ||
      code === '4064' ||
      code === 'MSSQL_4060' ||
      code === 'MSSQL_911' ||
      code === 'MSSQL_4064' ||
      /Cannot open database/i.test(message)
    ) {
      return 'database';
    }
    if (
      code === '18456' ||
      code === '18452' ||
      code === '18488' ||
      code === 'MSSQL_18456' ||
      code === 'MSSQL_18452' ||
      code === 'MSSQL_18488' ||
      code === 'MSSQL_ENTRA_AUTH' ||
      code === 'ELOGIN' ||
      /Login failed for user/i.test(message)
    ) {
      return 'login';
    }
    return undefined;
  },
  order: { navigator: 30, picker: 60, settings: 40 },
  settingsPage: {
    intro:
      'Defaults for new SQL Server connections. A saved connection keeps its own values, and each connection can still override these in its own dialog.',
    terms: ['mssql', 'azure sql', 't-sql']
  },
  providesDefaultSchema: true,
  connectionInput: {
    parseUri: parseSqlServerConnectionString,
    uriSchemes: ['sqlserver', 'mssql'],
    describeDetected: ({ host, port, database }) =>
      `SQL Server on ${host}${port ? `:${port}` : ''}${database ? `, database ${database}` : ''}`
  }
});
