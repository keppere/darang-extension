import {
  CREATE_PROCEDURE_RE,
  commonExportStrategy as commonStrategy,
  quoteBacktick,
  type ExportDialectStrategy,
  type ExportRoutine
} from '@host/main/dialects';
import {
  buildMysqlSequenceDdl,
  buildMysqlTableDdl,
  buildMysqlToPostgresTableDdl,
  checkIsMariaDB,
  getMysqlSequenceCurrentValue,
  loadMysqlCollations,
  sortMysqlViews
} from './mysqlDdl';
import { adaptMariaDbDdlForMysql } from './MariaDbToMysqlDdl';
import { missingDefinerNotes } from './missingDefiners';
import { mysqlObjectStrategy } from './mysqlObjectDdl';
import { underSqlMode } from '@ext/dialect-mysql/shared/mysqlDump';

/** MySQL has no `CREATE OR ALTER`: a routine is a procedure when it says so or returns nothing. */
const isProcedure = (routine: ExportRoutine, definition: string) =>
  CREATE_PROCEDURE_RE.test(definition) || routine.returnType === 'void';

export const mysqlStrategy: ExportDialectStrategy = {
  ...commonStrategy,
  ...mysqlObjectStrategy,
  detectMariaDB: checkIsMariaDB,
  usesReadSnapshot: true,

  async maxAllowedPacket(adapter, database) {
    try {
      const pktRes = await adapter.query<{ [key: string]: unknown }>(
        'SELECT @@max_allowed_packet',
        [],
        database
      );
      const rawPkt = Object.values(pktRes.rows[0] || {})[0];
      return rawPkt !== undefined && rawPkt !== null ? Number(rawPkt) : undefined;
    } catch {
      // Ignore: best-effort introspection
      return undefined;
    }
  },
  liveTransferNotes: missingDefinerNotes,
  loadCollations: loadMysqlCollations,
  adaptMariaDbTableDdl: adaptMariaDbDdlForMysql,

  databaseDdl(database, { drop, create }) {
    const qDb = quoteBacktick(database);
    let text = '';
    if (drop) text += `DROP DATABASE IF EXISTS ${qDb};\n`;
    if (create) text += `CREATE DATABASE IF NOT EXISTS ${qDb};\n` + `USE ${qDb};` + '\n\n';
    return text;
  },

  dropRoutineSql: routine =>
    `DROP ${isProcedure(routine, routine.definition || '') ? 'PROCEDURE' : 'FUNCTION'} IF EXISTS ${quoteBacktick(routine.name)};`,
  dropSequenceSql: (sequence, isMariaDB) =>
    isMariaDB ? `DROP SEQUENCE IF EXISTS ${quoteBacktick(sequence.name)};` : undefined,

  sequencesNeedMariaDB: true,
  async sequenceDdl(source, database, sequence) {
    const sql = await buildMysqlSequenceDdl(source, database, sequence.name);
    return { sql, fileSql: `${sql};` };
  },
  warnsOnSequenceDdlFailure: true,
  async sequencePosition(source, database, sequence) {
    const nextVal = await getMysqlSequenceCurrentValue(source, database, sequence.name);
    if (nextVal === undefined || nextVal === null) return undefined;
    const sql = `SELECT SETVAL(${quoteBacktick(sequence.name)}, ${nextVal}, 0);`;
    return { sql, params: [], fileSql: sql };
  },
  tableDdl: {
    mysql: (source, database, table) => buildMysqlTableDdl(source, database, table),
    postgresql: buildMysqlToPostgresTableDdl
  },

  routineFileText(definition, { sqlMode }) {
    const cleanDef = definition.replace(/;+\s*$/, '');
    return `${underSqlMode(`DELIMITER ;;\n${cleanDef};;\nDELIMITER ;`, sqlMode)}\n`;
  },
  async createRoutineLive(target, database, routine, definition) {
    const settings = { sqlMode: routine.sqlMode };
    if (isProcedure(routine, definition) && target.createOrReplaceProcedure) {
      await target.createOrReplaceProcedure(database, definition, undefined, undefined, settings);
    } else if (target.createOrReplaceFunction) {
      await target.createOrReplaceFunction(database, definition, undefined, undefined, settings);
    }
  },
  sortViews: sortMysqlViews
};
