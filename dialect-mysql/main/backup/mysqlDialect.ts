// MySQL (and MariaDB) as a backup dialect: the run, the chunk walk and the bisection are the shared engine's;
// this is the catalog knowledge and the SQL.

import {
  fitWarnings,
  isFatal,
  refKey,
  tableIdOf,
  type BackupDialect,
  type DatabaseAdapter,
  type DatabaseInfo,
  type MirrorColumn,
  type ObjectDefinition,
  type ObjectRef,
  type SqlQuery,
  type TableShape
} from '@host/main/backup';
import { errorMessage } from '@shared/utils/errors';
import { MYSQL_FIT_RULES } from './mysqlFitRules';
import {
  DROP_ORDER,
  autoIncrementOf,
  createOnTarget,
  dropStatement,
  listObjects,
  readDefinition
} from './mysqlObjects';
import {
  checkMirrorCompatibility,
  findInaccessibleTables,
  mirrorVersionNote,
  preflightBackup,
  readServerIdentity
} from './mysqlServerInfo';
import { TARGET_SESSION_MYSQL } from './mysqlSession';
import { mysqlTableSql } from './mysqlTableSql';
import {
  ERRNO_ABSENT_TABLE,
  ERRNO_ABSENT_TRIGGER,
  EVENT_PRIVILEGES,
  ROUTINE_PRIVILEGES,
  extractErrno,
  grantsCover,
  unprovenDropWarning
} from './privileges';

const ident = /^[A-Za-z0-9_]+$/;

interface IndexRow {
  idx: unknown;
  nonUnique: unknown;
  seq: unknown;
  col: unknown;
  nullable: unknown;
  sub: unknown;
}

/**
 * The column set rows are matched on: the primary key, else the shortest unique index whose columns are all NOT NULL,
 * whole (no prefix) and real (not an expression). Null when the table has neither.
 */
export function pickKeyColumns(
  indexRows: IndexRow[],
  columns: MirrorColumn[]
): MirrorColumn[] | null {
  const byName = new Map(columns.map(c => [c.name, c]));
  const indexes = new Map<string, IndexRow[]>();
  for (const r of indexRows) {
    const name = String(r.idx);
    if (!indexes.has(name)) indexes.set(name, []);
    indexes.get(name)!.push(r);
  }
  const usable: { name: string; cols: MirrorColumn[] }[] = [];
  for (const [name, rows] of indexes) {
    const isUnique = rows.every(r => String(r.nonUnique) === '0');
    const sorted = [...rows].sort((a, b) => Number(a.seq) - Number(b.seq));
    const whole = sorted.every(
      r =>
        r.col !== null &&
        r.col !== undefined &&
        (r.sub === null || r.sub === undefined) &&
        String(r.nullable ?? '').toUpperCase() !== 'YES'
    );
    if (!isUnique || !whole) continue;
    const cols = sorted.map(r => byName.get(String(r.col)));
    if (cols.some(c => !c)) continue;
    usable.push({ name, cols: cols as MirrorColumn[] });
  }
  if (usable.length === 0) return null;
  usable.sort((a, b) => {
    if (a.name === 'PRIMARY') return -1;
    if (b.name === 'PRIMARY') return 1;
    return a.cols.length - b.cols.length || a.name.localeCompare(b.name);
  });
  return usable[0].cols;
}

export const mysqlDialect: BackupDialect = {
  id: 'mysql',
  label: 'MySQL',
  systemDatabases: new Set(['mysql', 'information_schema', 'performance_schema', 'sys']),
  session: TARGET_SESSION_MYSQL,
  dropOrder: DROP_ORDER,
  beforeTables: [],
  afterTables: [['function'], ['procedure'], ['view'], ['trigger'], ['event']],
  retryKinds: new Set(['view']),
  lateKinds: new Set(),
  suspendsTriggers: true,
  rebuildCascades: false,
  tableSql: mysqlTableSql,
  unprovenDropWarning,

  readIdentity: readServerIdentity,
  checkCompatibility: checkMirrorCompatibility,
  versionNote: mirrorVersionNote,
  fitWarnings: (source, target, defs) => fitWarnings(MYSQL_FIT_RULES, source, target, defs),
  preflight: preflightBackup,

  async readDatabase(query: SqlQuery, database: string): Promise<DatabaseInfo | null> {
    const res = await query(
      `SELECT DEFAULT_CHARACTER_SET_NAME AS cs, DEFAULT_COLLATION_NAME AS coll
         FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?`,
      [database]
    );
    return res.rows.length === 0 ? null : { properties: res.rows[0] };
  },

  async ensureTargetDatabase(
    target: DatabaseAdapter,
    database: string,
    info: DatabaseInfo,
    q: (n: string) => string
  ): Promise<void> {
    const charset = String(info.properties.cs ?? '');
    const collation = String(info.properties.coll ?? '');
    // The source's collation may not exist on the destination's release (utf8mb4_0900_ai_ci on 5.7 or MariaDB): the
    // database then takes the charset's default, and every table still names its own collation.
    const attempts: string[] = [];
    if (ident.test(charset) && ident.test(collation)) {
      attempts.push(` CHARACTER SET ${charset} COLLATE ${collation}`);
    }
    if (ident.test(charset)) attempts.push(` CHARACTER SET ${charset}`);
    attempts.push('');
    const existing = await target.query(
      `SELECT DEFAULT_CHARACTER_SET_NAME AS cs, DEFAULT_COLLATION_NAME AS coll
         FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?`,
      [database]
    );
    const unknownCollation = (err: unknown) => {
      const e = err as { errno?: number; code?: string };
      return (
        e?.errno === 1273 ||
        e?.errno === 1115 ||
        e?.code === 'ER_UNKNOWN_COLLATION' ||
        e?.code === 'ER_UNKNOWN_CHARACTER_SET'
      );
    };
    if (existing.rows.length === 0) {
      for (const [i, options] of attempts.entries()) {
        try {
          await target.query(`CREATE DATABASE ${q(database)}${options}`);
          return;
        } catch (err) {
          if (i === attempts.length - 1 || !unknownCollation(err)) throw err;
        }
      }
      return;
    }
    const row = existing.rows[0];
    const options = attempts[0];
    if (options && (String(row.cs) !== charset || String(row.coll) !== collation)) {
      await target.query(`ALTER DATABASE ${q(database)}${options}`).catch(err => {
        // Only an unknown collation is let go: the destination keeps the one it has.
        if (!unknownCollation(err)) throw err;
      });
    }
  },

  listObjects,

  async readDefinitions(query, database, refs, side, q, onUnreadable) {
    const defs = new Map<string, ObjectDefinition>();
    for (const ref of refs) {
      try {
        const def = await readDefinition(query, database, ref, side, q);
        if (def) defs.set(refKey(ref), def);
        else onUnreadable(ref, 'its definition is hidden from this account');
      } catch (err) {
        if (isFatal(err)) throw err;
        onUnreadable(ref, errorMessage(err));
      }
    }
    return defs;
  },

  findInaccessibleTables(query, database, tables, q) {
    return findInaccessibleTables(
      query,
      database,
      tables.map(t => t.name),
      q
    );
  },

  createDropProver(sq, database, q) {
    let cachedGrantRows: string[] | null = null;
    const getGrantRows = async (): Promise<string[]> => {
      if (cachedGrantRows !== null) return cachedGrantRows;
      try {
        const res = await sq('SHOW GRANTS');
        cachedGrantRows = res.rows
          .map(r => Object.values(r)[0])
          .filter((v): v is string => typeof v === 'string');
      } catch {
        cachedGrantRows = [];
      }
      return cachedGrantRows;
    };
    return async (candidate: ObjectRef): Promise<boolean> => {
      if (candidate.kind === 'table' || candidate.kind === 'view') {
        try {
          await sq(`SELECT 1 FROM ${q(database)}.${q(candidate.name)} LIMIT 0`);
          return false;
        } catch (err) {
          if (isFatal(err)) throw err;
          return extractErrno(err) === ERRNO_ABSENT_TABLE;
        }
      }
      if (candidate.kind === 'trigger') {
        try {
          await sq(`SHOW CREATE TRIGGER ${q(database)}.${q(candidate.name)}`);
          return false;
        } catch (err) {
          if (isFatal(err)) throw err;
          return extractErrno(err) === ERRNO_ABSENT_TRIGGER;
        }
      }
      if (candidate.kind === 'event') {
        return grantsCover(await getGrantRows(), database, EVENT_PRIVILEGES);
      }
      if (candidate.kind === 'function' || candidate.kind === 'procedure') {
        return grantsCover(await getGrantRows(), database, ROUTINE_PRIVILEGES);
      }
      return false;
    };
  },

  dropStatement,

  create: (query, def, q) => createOnTarget(query, def, q),

  async tableStats(query: SqlQuery, database: string): Promise<Map<string, number>> {
    const res = await query(
      `SELECT TABLE_NAME AS name, AVG_ROW_LENGTH AS avgLen FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'`,
      [database]
    );
    return new Map(res.rows.map(r => [String(r.name), Number(r.avgLen) || 0]));
  },

  async readShape(query: SqlQuery, database: string, table: ObjectRef): Promise<TableShape> {
    const cols = await query(
      `SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, EXTRA AS extra
         FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
        ORDER BY ORDINAL_POSITION`,
      [database, table.name]
    );
    const columns: MirrorColumn[] = cols.rows
      .filter(r => !/\b(virtual|stored) generated\b/i.test(String(r.extra ?? '')))
      .map(r => ({ name: String(r.name), type: String(r.type) }));
    const idx = await query(
      `SELECT INDEX_NAME AS idx, NON_UNIQUE AS nonUnique, SEQ_IN_INDEX AS seq, COLUMN_NAME AS col,
              NULLABLE AS nullable, SUB_PART AS sub
         FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
        ORDER BY INDEX_NAME, SEQ_IN_INDEX`,
      [database, table.name]
    );
    return { columns, keyColumns: pickKeyColumns(idx.rows as unknown as IndexRow[], columns) };
  },

  async afterTableCreated({ target, srcDef, ref, database, q, sameRelease }) {
    // Two releases print a table differently, and the mirror compares each side with its own past (K1), so only the same
    // release is expected to print it alike: there, a table that does not would be rebuilt every run.
    if (!sameRelease) return [];
    const printed = (await target(`SHOW CREATE TABLE ${q(database)}.${q(ref.name)}`)).rows[0];
    const printedDdl = String(printed?.['Create Table'] ?? '');
    if (printedDdl && printedDdl.replace(/\sAUTO_INCREMENT=\d+/i, '') !== srcDef.signature) {
      return [
        `${tableIdOf(ref)}: the destination prints a different definition than the source after it is created.`
      ];
    }
    return [];
  },

  async afterTableSynced({ target, srcDef, ref, database, q }) {
    // The counter moves on its own; set it to the source's so a swapped direction does not reuse ids.
    const sourceCounter = autoIncrementOf(srcDef.ddl);
    if (!sourceCounter) return;
    const printed = (await target(`SHOW CREATE TABLE ${q(database)}.${q(ref.name)}`)).rows[0];
    if (autoIncrementOf(String(printed?.['Create Table'] ?? '')) !== sourceCounter) {
      await target(`ALTER TABLE ${q(ref.name)} AUTO_INCREMENT = ${sourceCounter}`);
    }
  }
};
