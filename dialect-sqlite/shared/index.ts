import { defineDialectCore } from '@host/shared/dialects';
import { manifest } from '../manifest';
import type { DialectCore } from '@host/shared/dialects';
import { cleanObject } from '@shared/utils/cleanObject';
import { sqliteFamilySchemaCapabilities } from '@ext/dialect-sqlite/shared/family/caps/schema';
import { sqliteFamilySqlSyntaxCapabilities } from '@ext/dialect-sqlite/shared/family/caps/sqlSyntax';
import { sqliteFamilyTableEditorCapabilities } from '@ext/dialect-sqlite/shared/family/caps/tableEditor';
import { sqliteFamilyTriggerEditorCapabilities } from '@ext/dialect-sqlite/shared/family/caps/triggerEditor';
import { sqliteFamilyViewEditorCapabilities } from '@ext/dialect-sqlite/shared/family/caps/viewEditor';
import { sqliteFamilyIntrospectionLog } from '@ext/dialect-sqlite/shared/family/caps/introspectionLog';
import { sqliteFamilySqlValue } from '@ext/dialect-sqlite/shared/family/sqliteValues';
import { buildSQLitePreviewSQL } from '@ext/dialect-sqlite/shared/family/sqliteSqlBuilder';
import { SQLITE_FAMILY_TYPE_KEYWORDS } from '@ext/dialect-sqlite/shared/family/typeKeywords';
import { isSqliteFamilyPrimaryIndex } from '@ext/dialect-sqlite/shared/family/isPrimaryIndex';
import { sqliteConnectionCapabilities } from './caps/connection';
import { sqliteConnectionDefaults } from './caps/connectionDefaults';
import { sqliteExportCapabilities } from './caps/export';
import { sqliteQueryExecution } from './caps/queryExecution';
import { sqliteTerminology } from './caps/terminology';
import type { SqliteOptions } from './sqliteConfig';
import { parseSqlitePath, parseSqliteUri } from './sqliteConnectionString';

export const sqliteCore: DialectCore<'sqlite'> = defineDialectCore<'sqlite'>({
  manifest,
  id: 'sqlite',
  caps: {
    connection: sqliteConnectionCapabilities,
    connectionDefaults: sqliteConnectionDefaults,
    // A query can read an attached database, and the engine names the one each column comes from.
    schema: { ...sqliteFamilySchemaCapabilities, dmlFollowsColumnOrigin: true },
    sqlSyntax: sqliteFamilySqlSyntaxCapabilities,
    tableEditor: sqliteFamilyTableEditorCapabilities,
    triggerEditor: sqliteFamilyTriggerEditorCapabilities,
    viewEditor: sqliteFamilyViewEditorCapabilities,
    export: sqliteExportCapabilities,
    terminology: sqliteTerminology,
    queryExecution: sqliteQueryExecution,
    introspectionLog: sqliteFamilyIntrospectionLog
  },
  sqlValue: sqliteFamilySqlValue,
  previewBuilders: (def, mode, initial) => buildSQLitePreviewSQL(def, mode, initial),
  typeKeywords: SQLITE_FAMILY_TYPE_KEYWORDS,
  isPrimaryIndex: isSqliteFamilyPrimaryIndex,
  order: { navigator: 40, picker: 30, settings: 30 },
  settingsPage: {
    intro:
      "Defaults for new SQLite connections. A saved connection keeps its own values, and each connection can still override these in its own dialog. Options left alone keep SQLite's own default.",
    terms: []
  },
  connectionInput: {
    parseUri: parseSqliteUri,
    parsePath: parseSqlitePath,
    describeDetected: ({ filePath }) => `SQLite file ${filePath}`,
    sanitizeFileOptions: (draft, inMemory) => {
      const extensions = (draft.sqliteExtensions ?? []).filter(Boolean);
      return {
        sqliteOptions: cleanObject<SqliteOptions>(
          inMemory
            ? { ...draft.sqliteOptions, readOnly: undefined, fileMustExist: undefined }
            : draft.sqliteOptions
        ),
        showSystemObjects: draft.showSystemObjects || undefined,
        sqliteAllowExtensions: draft.sqliteAllowExtensions || undefined,
        sqliteExtensions: draft.sqliteAllowExtensions && extensions.length ? extensions : undefined
      };
    }
  }
});

export * from './sqliteConfig';
export * from './sqliteConnectionString';
