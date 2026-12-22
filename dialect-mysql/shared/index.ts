import { defineDialectCore } from '@host/shared/dialects';
import { manifest } from '../manifest';
import type { DialectCore } from '@host/shared/dialects';
import { buildMySQLPreviewSQL } from './mysqlSqlBuilder';
import { mysqlValueStrategy } from './mysqlValues';
import { mysqlConnectionCapabilities } from './caps/connection';
import { mysqlConnectionDefaults } from './caps/connectionDefaults';
import { mysqlExportCapabilities } from './caps/export';
import { mysqlIntrospectionLog } from './caps/introspectionLog';
import { mysqlQueryExecution } from './caps/queryExecution';
import { mariadbSchemaCapabilities, mysqlSchemaCapabilities } from './caps/schema';
import { mysqlSqlSyntaxCapabilities } from './caps/sqlSyntax';
import { mysqlTableEditorCapabilities } from './caps/tableEditor';
import { mysqlTerminology } from './caps/terminology';
import { mysqlTriggerEditorCapabilities } from './caps/triggerEditor';
import { mysqlViewEditorCapabilities } from './caps/viewEditor';

/** The column types the table editor's type box suggests before the server's own list has loaded. */
export const MYSQL_TYPE_KEYWORDS: readonly string[] = [
  'int',
  'varchar',
  'text',
  'datetime',
  'timestamp',
  'tinyint',
  'smallint',
  'mediumint',
  'bigint',
  'decimal',
  'float',
  'double',
  'bit',
  'char',
  'blob',
  'json',
  'date',
  'time',
  'year',
  'binary',
  'varbinary'
];

export const mysqlCore: DialectCore<'mysql'> = defineDialectCore<'mysql'>({
  manifest,
  id: 'mysql',
  caps: {
    connection: mysqlConnectionCapabilities,
    connectionDefaults: mysqlConnectionDefaults,
    schema: mysqlSchemaCapabilities,
    sqlSyntax: mysqlSqlSyntaxCapabilities,
    tableEditor: mysqlTableEditorCapabilities,
    triggerEditor: mysqlTriggerEditorCapabilities,
    viewEditor: mysqlViewEditorCapabilities,
    export: mysqlExportCapabilities,
    terminology: mysqlTerminology,
    queryExecution: mysqlQueryExecution,
    introspectionLog: mysqlIntrospectionLog
  },
  sqlValue: mysqlValueStrategy,
  previewBuilders: (def, mode, initial, _schema, serverVersion) =>
    buildMySQLPreviewSQL(def, mode, initial, serverVersion),
  typeKeywords: MYSQL_TYPE_KEYWORDS,
  isPrimaryIndex: index => index.name === 'PRIMARY',
  classifyConnectError: ({ code, message }) => {
    if (
      code === 'ER_BAD_DB_ERROR' ||
      code === 'ER_DBACCESS_DENIED_ERROR' ||
      /Unknown database/i.test(message)
    ) {
      return 'database';
    }
    if (
      code === 'ER_ACCESS_DENIED_ERROR' ||
      code === 'ER_ACCESS_DENIED_NO_PASSWORD_ERROR' ||
      code === 'ER_NOT_SUPPORTED_AUTH_MODE' ||
      /Access denied for user/i.test(message)
    ) {
      return 'login';
    }
    return undefined;
  },
  order: { navigator: 20, picker: 20, settings: 20 },
  settingsPage: {
    intro:
      'Defaults for new MySQL connections. A saved connection keeps its own values, and each connection can still override these in its own dialog.',
    terms: ['mariadb']
  },
  connectionInput: {
    uriSchemes: ['mysql', 'mariadb'],
    describeDetected: ({ host, port, database }) =>
      `MySQL on ${host}${port ? `:${port}` : ''}${database ? `, database ${database}` : ''}`
  },
  mayBeMariaDB: true,
  schemaForServer: serverVersion =>
    /mariadb/i.test(serverVersion) ? mariadbSchemaCapabilities : undefined
});
