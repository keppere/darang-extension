import { defineDialectCore } from '@host/shared/dialects';
import { manifest } from '../manifest';
import { type DialectCore } from '@host/shared/dialects';
import { cleanObject } from '@shared/utils/cleanObject';
import { duckdbConnectionCapabilities } from './caps/connection';
import { duckdbConnectionDefaults } from './caps/connectionDefaults';
import { duckdbExportCapabilities } from './caps/export';
import { duckdbIntrospectionLog } from './caps/introspectionLog';
import { duckdbQueryExecution } from './caps/queryExecution';
import { duckdbSchemaCapabilities } from './caps/schema';
import { duckdbSqlSyntaxCapabilities } from './caps/sqlSyntax';
import { duckdbTableEditorCapabilities } from './caps/tableEditor';
import { duckdbTerminology } from './caps/terminology';
import { duckdbTriggerEditorCapabilities } from './caps/triggerEditor';
import { duckdbViewEditorCapabilities } from './caps/viewEditor';
import { duckdbValueStrategy } from './duckdbNestedValue';
import { buildDuckdbPreviewSQL } from './duckdbSqlBuilder';
import { parseDuckdbPath, parseDuckdbUri } from './duckdbConnectionString';
import type { DuckdbOptions } from './duckdbConfig';

export const DUCKDB_TYPE_KEYWORDS: readonly string[] = [
  'BIGINT',
  'BIT',
  'BLOB',
  'BOOLEAN',
  'DATE',
  'DECIMAL',
  'DOUBLE',
  'ENUM',
  'FLOAT',
  'HUGEINT',
  'INTEGER',
  'INTERVAL',
  'JSON',
  'LIST',
  'MAP',
  'SMALLINT',
  'STRUCT',
  'TIME',
  'TIMESTAMP',
  'TIMESTAMPTZ',
  'TINYINT',
  'UBIGINT',
  'UHUGEINT',
  'UINTEGER',
  'UNION',
  'USMALLINT',
  'UTINYINT',
  'UUID',
  'VARCHAR'
];

export const duckdbCore: DialectCore<'duckdb'> = defineDialectCore<'duckdb'>({
  manifest,
  id: 'duckdb',
  caps: {
    connection: duckdbConnectionCapabilities,
    connectionDefaults: duckdbConnectionDefaults,
    schema: duckdbSchemaCapabilities,
    sqlSyntax: duckdbSqlSyntaxCapabilities,
    tableEditor: duckdbTableEditorCapabilities,
    triggerEditor: duckdbTriggerEditorCapabilities,
    viewEditor: duckdbViewEditorCapabilities,
    export: duckdbExportCapabilities,
    terminology: duckdbTerminology,
    queryExecution: duckdbQueryExecution,
    introspectionLog: duckdbIntrospectionLog
  },
  sqlValue: duckdbValueStrategy,
  previewBuilders: (def, mode, initial, schema) =>
    buildDuckdbPreviewSQL(def, mode, initial, schema),
  typeKeywords: DUCKDB_TYPE_KEYWORDS,
  isPrimaryIndex: index => index.isPrimaryKey ?? false,
  order: { navigator: 70, picker: 70, settings: 70 },
  settingsPage: {
    intro:
      "Defaults for new DuckDB connections. A saved connection keeps its own values, and each connection can still override these in its own dialog. Options left alone keep DuckDB's own default.",
    terms: ['duck', 'parquet', 'analytics']
  },
  nativeImportEmptyFileErrorCode: 'DUCKDB_BAD_OPTION',
  connectionInput: {
    parseUri: parseDuckdbUri,
    parsePath: parseDuckdbPath,
    describeDetected: ({ filePath }) => `DuckDB file ${filePath}`,
    extractParsedOptions: info =>
      info.duckdbOptions !== undefined ? { duckdbOptions: info.duckdbOptions } : {},
    sanitizeFileOptions: (draft, inMemory) => ({
      duckdbOptions: cleanObject<DuckdbOptions>(
        inMemory
          ? {
              ...draft.duckdbOptions,
              readOnly: undefined,
              fileMustExist: undefined,
              storageVersion: undefined
            }
          : draft.duckdbOptions
      )
    }),
    mergePrefill: (carried, prefill) => {
      if (!prefill.duckdbOptions || typeof prefill.duckdbOptions !== 'object') return {};
      const existing =
        carried.duckdbOptions && typeof carried.duckdbOptions === 'object'
          ? (carried.duckdbOptions as Record<string, unknown>)
          : {};
      return {
        duckdbOptions: {
          ...existing,
          ...(prefill.duckdbOptions as Record<string, unknown>)
        }
      };
    }
  }
});

export * from './duckdbConfig';
export * from './duckdbConnectionString';
export * from './duckdbErrors';
export { nestedValueCast, nestedValueLiteral } from './duckdbNestedValue';
export * from './duckdbTableDdl';
export * from './duckdbSqlBuilder';
