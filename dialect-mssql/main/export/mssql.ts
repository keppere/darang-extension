import { calculateInsertChunkSize, fkKey, stripGo } from '@host/main/dialects';
import { dropForeignKeyIfExists } from './mssqlDump';
import { rewriteToCreateOrAlter } from '@ext/dialect-mssql/shared/mssqlRoutineDdl';
import {
  CREATE_PROCEDURE_RE,
  commonExportStrategy as commonStrategy,
  quoteBracket,
  type ExportDialectStrategy,
  type ExportObjectRef
} from '@host/main/dialects';
import {
  buildMssqlSequenceDdl,
  buildMssqlTableDdl,
  buildUntrustedChecksSql,
  buildMssqlTriggerDdl,
  buildMssqlViewDdl,
  sortMssqlObjectsByDependency
} from './mssqlDdl';

/** `[schema].[name]`, defaulting the schema to `dbo`. */
const qualified = (obj: ExportObjectRef) =>
  `${quoteBracket(obj.schema || 'dbo')}.${quoteBracket(obj.name)}`;

const BUILT_IN_SCHEMAS = new Set(['dbo', 'guest', 'sys', 'information_schema']);

export const mssqlStrategy: ExportDialectStrategy = {
  ...commonStrategy,
  stepIsolation: 'save-transaction',
  batchTerminator: '\nGO',
  usesGoBatches: true,

  async systemVersionedTables(adapter, database) {
    const temporal = await adapter.query<{ s: string; n: string; kind: number }>(
      `SELECT SCHEMA_NAME(schema_id) AS s, name AS n, temporal_type AS kind FROM sys.tables WHERE temporal_type > 0`,
      [],
      database
    );
    return {
      history: new Set(temporal.rows.filter(r => r.kind === 1).map(r => fkKey(r.s, r.n))),
      versioned: temporal.rows.filter(r => r.kind === 2).map(r => fkKey(r.s, r.n))
    };
  },
  async isAzureSqlDatabase(adapter) {
    try {
      const res = await adapter.query<{ edition: number }>(
        "SELECT CAST(SERVERPROPERTY('EngineEdition') AS INT) AS edition",
        []
      );
      return Number(res.rows[0]?.edition) === 5;
    } catch {
      // Can't tell: take the normal path so the real error surfaces from CREATE/DROP DATABASE.
      return false;
    }
  },
  explainFailedCommit(err, warnings) {
    // A doomed transaction is already rolled back, so COMMIT only says "no corresponding BEGIN"
    // (Msg 3902). Say what actually happened and why instead of that.
    const text = `${(err as { code?: string })?.code ?? ''} ${(err as Error)?.message ?? ''}`;
    if (!/\b3902\b/.test(text)) return undefined;
    const why = warnings.length > 0 ? ` First problems: ${warnings.slice(0, 3).join(' | ')}` : '';
    return new Error(
      `The target database rolled the transfer back, so nothing was committed.${why}`
    );
  },

  databaseDdl(database, { drop, create }) {
    const qDb = quoteBracket(database);
    const escDb = database.replace(/'/g, "''");
    let text = '';
    if (drop) {
      text +=
        `IF CAST(SERVERPROPERTY('EngineEdition') AS INT) <> 5\n` +
        `BEGIN\n` +
        `  DROP DATABASE IF EXISTS ${qDb};\n` +
        `END\n` +
        `GO\n\n`;
    }
    if (create) {
      text +=
        `IF CAST(SERVERPROPERTY('EngineEdition') AS INT) <> 5\n` +
        `BEGIN\n` +
        `  IF DB_ID(N'${escDb}') IS NULL\n` +
        `    CREATE DATABASE ${qDb};\n` +
        `END\n` +
        `GO\n` +
        `USE ${qDb};\n` +
        `GO\n\n`;
    }
    return text;
  },

  dropTriggerSql: async (_source, _database, trigger) =>
    `DROP TRIGGER IF EXISTS ${qualified(trigger)};`,
  dropViewSql: view => `DROP VIEW IF EXISTS ${qualified(view)};`,
  dropTableSql: (quote, table) =>
    `DROP TABLE IF EXISTS ${quote(table.schema || 'dbo')}.${quote(table.name)};`,
  dropsTablesInReverse: true,
  dropForeignKeySql: (table, fk) => dropForeignKeyIfExists(qualified(table), quoteBracket(fk.name)),
  // DROP FUNCTION on a procedure's name is error 3705 even with IF EXISTS.
  dropRoutineSql: routine =>
    `DROP ${CREATE_PROCEDURE_RE.test(routine.definition || '') ? 'PROCEDURE' : 'FUNCTION'} IF EXISTS ${qualified(routine)};`,
  dropSequenceSql: sequence =>
    `DROP SEQUENCE IF EXISTS ${quoteBracket(sequence.schema)}.${quoteBracket(sequence.name)};`,

  isBuiltInSchema: schema => !schema || BUILT_IN_SCHEMAS.has(schema.toLowerCase()),
  createSchemaSql(schema) {
    const escSch = schema.replace(/'/g, "''");
    const qSch = schema.replace(/'/g, "''").replace(/]/g, ']]');
    return `IF SCHEMA_ID(N'${escSch}') IS NULL EXEC(N'CREATE SCHEMA [${qSch}]');`;
  },
  blankLineAfterEachSchema: true,
  async sequenceDdl(source, database, sequence) {
    return { sql: await buildMssqlSequenceDdl(source, database, sequence.schema, sequence.name) };
  },
  sequenceDdlCarriesPosition: true,
  deferredForeignKeys: true,
  tableDdl: { mssql: buildMssqlTableDdl },
  constraintsAfterRowsSql: (source, database, { schema, name }) =>
    buildUntrustedChecksSql(source, database, schema || 'dbo', name),
  isUninsertableType(type) {
    const lower = type.toLowerCase();
    return lower === 'rowversion' || lower === 'timestamp';
  },
  fileInserts: {
    maxBatchRows: columnCount => calculateInsertChunkSize(columnCount, 2000, 1000),
    batchSeparator: ';\nGO\n\n',
    singleRowTerminator: ';\nGO\n',
    identityInsert: true
  },
  liveInsertsAsLiterals: true,

  sortRoutines: sortMssqlObjectsByDependency,
  routineFileText(definition) {
    const def = rewriteToCreateOrAlter(definition);
    return def.endsWith(';') ? def + '\nGO\n\n' : def + ';\nGO\n\n';
  },
  async createRoutineLive(target, database, _routine, definition) {
    const isProc = CREATE_PROCEDURE_RE.test(definition);
    const cleanDdl = stripGo(rewriteToCreateOrAlter(definition, isProc ? 'PROCEDURE' : 'FUNCTION'));
    await target.query(cleanDdl, [], database);
  },
  sortViews: (source, database, views) => sortMssqlObjectsByDependency(source, database, views),
  viewDdl: (source, database, view) => buildMssqlViewDdl(source, database, view.name, view.schema),
  liveObjectsUseDdl: true,
  triggerDdl: (source, database, trigger) =>
    buildMssqlTriggerDdl(source, database, trigger.name, trigger.schema),
  async triggerStateSql(source, database, trigger) {
    const { isDisabled, table } = await source.getTrigger(database, trigger.name, trigger.schema);
    if (!isDisabled) return undefined;
    return `DISABLE TRIGGER ${qualified(trigger)} ON ${qualified({ ...trigger, name: table })};`;
  },
  suspendForeignKey(table, fk) {
    if (fk.isDisabled) return undefined;
    const key = `${quoteBracket(table.schema || 'dbo')}.${quoteBracket(fk.name)}`;
    const alter = (change: string) =>
      `IF OBJECT_ID(N'${key.replace(/'/g, "''")}', N'F') IS NOT NULL ` +
      `ALTER TABLE ${qualified(table)} ${change} CONSTRAINT ${quoteBracket(fk.name)};`;
    return {
      suspend: alter('NOCHECK'),
      resume: alter(`WITH ${fk.isNotTrusted ? 'NOCHECK' : 'CHECK'} CHECK`)
    };
  }
};
