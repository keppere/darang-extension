import { defineDialectCore } from '@host/shared/dialects';
import { manifest } from '../manifest';
import type { DialectCore, SqlValueStrategy } from '@host/shared/dialects';
import type { ConnectionConfig } from '@shared/types/connection.types';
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

/** An integer in the text of an INSERT leaves one more of the 100 parameters of a statement for another value. */
const d1SqlValue: SqlValueStrategy = {
  ...sqliteFamilySqlValue,
  inlineSql: value =>
    Number.isSafeInteger(value) && !Object.is(value, -0)
      ? String(value)
      : sqliteFamilySqlValue.inlineSql(value)
};

/**
 * What a paste names: a link of the Cloudflare dashboard (`dash.cloudflare.com/<account>/…/d1/databases/<database>`), or
 * `d1://<account>`. The API token is not in either.
 */
function detectD1Paste(raw: string): Partial<ConnectionConfig> | null {
  const url = URL.canParse(raw) ? new URL(raw) : undefined;
  if (url?.protocol === 'd1:') {
    const account = /^d1:\/\/([0-9a-f]{32})\b/i.exec(raw)?.[1];
    return account ? { accountId: account } : {};
  }
  if (url?.hostname !== 'dash.cloudflare.com' || !/\/d1(?:\/|$)/.test(url.pathname)) return null;
  const account = /^\/([0-9a-f]{32})(?:\/|$)/i.exec(url.pathname)?.[1];
  return account ? { accountId: account } : {};
}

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
  previewBuilders: (def, mode, initial) =>
    buildSQLitePreviewSQL(def, mode, initial, undefined, { isOneRequest: true }),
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
    detectPaste: detectD1Paste,
    describeDetected: () => 'Cloudflare D1'
  }
});
