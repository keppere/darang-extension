import { defineDialectCore } from '@host/shared/dialects';
import { manifest } from '../manifest';
import type { DialectCore, SqlValueStrategy } from '@host/shared/dialects';
import { sqliteFamilySqlSyntaxCapabilities } from '@ext/dialect-sqlite/shared/family/caps/sqlSyntax';
import { sqliteFamilyTableEditorCapabilities } from '@ext/dialect-sqlite/shared/family/caps/tableEditor';
import { sqliteFamilyTriggerEditorCapabilities } from '@ext/dialect-sqlite/shared/family/caps/triggerEditor';
import { sqliteFamilyViewEditorCapabilities } from '@ext/dialect-sqlite/shared/family/caps/viewEditor';
import { sqliteFamilyIntrospectionLog } from '@ext/dialect-sqlite/shared/family/caps/introspectionLog';
import { sqliteFamilySqlValue } from '@ext/dialect-sqlite/shared/family/sqliteValues';
import { buildSQLitePreviewSQL } from '@ext/dialect-sqlite/shared/family/sqliteSqlBuilder';
import { SQLITE_FAMILY_TYPE_KEYWORDS } from '@ext/dialect-sqlite/shared/family/typeKeywords';
import { isSqliteFamilyPrimaryIndex } from '@ext/dialect-sqlite/shared/family/isPrimaryIndex';
import { d1ConnectionCapabilities } from './caps/connection';
import { d1ConnectionDefaults } from './caps/connectionDefaults';
import { d1ExportCapabilities } from './caps/export';
import { d1QueryExecution } from './caps/queryExecution';
import { d1SchemaCapabilities } from './caps/schema';
import { d1Terminology } from './caps/terminology';

/** The API takes its parameters as JSON, which has no bytes and does not tell an integer from a REAL. */
const d1SqlValue: SqlValueStrategy = {
  ...sqliteFamilySqlValue,
  inlineSql(value) {
    if (value instanceof Uint8Array) {
      return `x'${Array.from(value, byte => byte.toString(16).padStart(2, '0')).join('')}'`;
    }
    return Number.isSafeInteger(value) && !Object.is(value, -0)
      ? String(value)
      : sqliteFamilySqlValue.inlineSql(value);
  }
};

export const d1Core: DialectCore<'d1'> = defineDialectCore<'d1'>({
  manifest,
  id: 'd1',
  providesConnectionNote: true,
  caps: {
    connection: d1ConnectionCapabilities,
    connectionDefaults: d1ConnectionDefaults,
    schema: d1SchemaCapabilities,
    sqlSyntax: sqliteFamilySqlSyntaxCapabilities,
    tableEditor: sqliteFamilyTableEditorCapabilities,
    triggerEditor: sqliteFamilyTriggerEditorCapabilities,
    viewEditor: sqliteFamilyViewEditorCapabilities,
    export: d1ExportCapabilities,
    terminology: d1Terminology,
    queryExecution: d1QueryExecution,
    introspectionLog: sqliteFamilyIntrospectionLog
  },
  sqlValue: d1SqlValue,
  previewBuilders: (def, mode, initial) => buildSQLitePreviewSQL(def, mode, initial),
  typeKeywords: SQLITE_FAMILY_TYPE_KEYWORDS,
  isPrimaryIndex: isSqliteFamilyPrimaryIndex,
  classifyConnectError: ({ code, message, status }) => {
    const httpStatus = status ?? (Number(code?.match(/^D1_HTTP_(\d{3})$/)?.[1]) || undefined);
    if (
      httpStatus === 401 ||
      httpStatus === 403 ||
      /authentication|unauthori[sz]ed|forbidden/i.test(message)
    ) {
      return 'api';
    }
    if (httpStatus === 404 || /database.*not found|not found.*database/i.test(message)) {
      return 'database';
    }
    return 'api';
  },
  order: { navigator: 50, picker: 40, settings: 50 },
  settingsPage: {
    intro:
      'Defaults for new Cloudflare D1 connections. A saved connection keeps its own values, and each connection can still override these in its own dialog. The account id, database id and API token are saved per connection, sealed under your master key.',
    terms: ['cloudflare']
  },
  connectionInput: {
    describeDetected: ({ host, port, database }) =>
      `Cloudflare D1 on ${host}${port ? `:${port}` : ''}${database ? `, database ${database}` : ''}`
  }
});
