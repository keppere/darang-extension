// ──────────────────────────────────────────────
// SQLiteAdapter — Table management: createTable, dropTable, editTable.
// ──────────────────────────────────────────────

import type Database from 'better-sqlite3';
import type {
  ForeignKeyDefinition,
  ForeignKeyInfo,
  IndexDefinition,
  TableDefinition
} from '@shared/types/query.types';
import { errorMessage } from '@shared/utils/errors';
import { isSqliteFamilyPrimaryIndex } from '@ext/dialect-sqlite/shared/family/isPrimaryIndex';
import {
  createSqliteTableStatements,
  planSqliteTableEdit,
  type SqliteLiveSchema,
  type SqliteReferencingFk,
  type SqliteSchemaObject,
  type SqliteEditPlan
} from '@ext/dialect-sqlite/shared/family/sqliteTableDdl';
import {
  injectSchemaQualifier,
  quoteSqliteIdent
} from '@ext/dialect-sqlite/shared/family/sqliteTokens';
import type { SQLiteAdapter } from './SQLiteAdapter';

const q = quoteSqliteIdent;

export interface SQLiteAdapterTableMixin {
  createTable(database: string, definition: TableDefinition, schema?: string): Promise<void>;
  dropTable(database: string, table: string, schema?: string): Promise<void>;
  editTable(
    database: string,
    oldName: string,
    definition: TableDefinition,
    schema?: string
  ): Promise<void>;
}

interface FkCheckRow {
  table: string;
  rowid: number | bigint | null;
  parent: string;
  fkid: number;
}

type FkCheckSnapshot = { ok: true; rows: FkCheckRow[] } | { ok: false; error: string };

function groupForeignKeys(fks: ForeignKeyInfo[]): ForeignKeyDefinition[] {
  const map = new Map<string, ForeignKeyDefinition>();
  for (const fk of fks) {
    const existing = map.get(fk.name);
    if (existing) {
      existing.columns.push(fk.column);
      existing.referencedColumns.push(fk.referencedColumn);
    } else {
      map.set(fk.name, {
        name: fk.name,
        columns: [fk.column],
        referencedTable: fk.referencedTable,
        referencedColumns: [fk.referencedColumn],
        onUpdate: (fk.onUpdate || 'NO ACTION') as ForeignKeyDefinition['onUpdate'],
        onDelete: (fk.onDelete || 'NO ACTION') as ForeignKeyDefinition['onDelete']
      });
    }
  }
  return [...map.values()];
}

function readFkCheck(db: Database.Database, sch: string, table: string): FkCheckSnapshot {
  try {
    const rows = db
      .prepare(`PRAGMA ${q(sch)}.foreign_key_check(${q(table)})`)
      .all() as FkCheckRow[];
    return { ok: true, rows };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

/**
 * What SQLite says about a view or trigger that names something the schema does not have. Renaming a column checks them all,
 * and the new name is the old one and is taken back, so nothing changes.
 */
function readSchemaProblem(db: Database.Database, sch: string, table: string): string | undefined {
  const column = db
    .prepare(`SELECT name FROM pragma_table_info(?, ?) LIMIT 1`)
    .pluck()
    .get(table, sch) as string;
  db.exec('SAVEPOINT darang_schema_check');
  try {
    db.exec(`ALTER TABLE ${q(sch)}.${q(table)} RENAME COLUMN ${q(column)} TO ${q(column)}`);
    return undefined;
  } catch (err) {
    return errorMessage(err);
  } finally {
    db.exec('ROLLBACK TO darang_schema_check');
    db.exec('RELEASE darang_schema_check');
  }
}

function countByKey(items: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const k of items) counts.set(k, (counts.get(k) ?? 0) + 1);
  return counts;
}

function hasNewFkViolations(
  before: FkCheckSnapshot,
  after: FkCheckSnapshot,
  keyFn: (r: FkCheckRow) => string
): string | null {
  if (!after.ok) {
    return before.ok ? after.error : null;
  }
  if (!before.ok) return null;
  const beforeCounts = countByKey(before.rows.map(keyFn));
  const afterCounts = countByKey(after.rows.map(keyFn));
  for (const [key, count] of afterCounts) {
    if (count > (beforeCounts.get(key) ?? 0)) {
      return `foreign key violation (${key})`;
    }
  }
  return null;
}

function readReferencingFks(
  db: Database.Database,
  sch: string,
  targetTable: string,
  allTableNames: string[]
): SqliteReferencingFk[] {
  const targetLower = targetTable.toLowerCase();
  const out: SqliteReferencingFk[] = [];

  for (const tbl of allTableNames) {
    const rows = db.prepare(`PRAGMA ${q(sch)}.foreign_key_list(${q(tbl)})`).all() as Array<{
      id: number;
      seq: number;
      table: string;
      from: string;
      to: string | null;
      on_update: string;
      on_delete: string;
    }>;
    const byId = new Map<number, typeof rows>();
    for (const r of rows) {
      if (r.table.toLowerCase() !== targetLower) continue;
      const list = byId.get(r.id);
      if (list) list.push(r);
      else byId.set(r.id, [r]);
    }
    for (const group of byId.values()) {
      group.sort((a, b) => a.seq - b.seq);
      out.push({
        table: tbl,
        fromColumns: group.map(r => r.from),
        toColumns: group.map(r => r.to).filter((c): c is string => c !== null && c !== ''),
        onUpdate: group[0].on_update,
        onDelete: group[0].on_delete
      });
    }
  }

  return out;
}

function readSequenceValue(
  db: Database.Database,
  sch: string,
  table: string
): number | bigint | undefined {
  const exists = db
    .prepare(
      `SELECT 1 FROM ${q(sch)}.sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'`
    )
    .get();
  if (!exists) return undefined;
  const stmt = db.prepare(`SELECT seq FROM ${q(sch)}.sqlite_sequence WHERE name = ?`);
  stmt.safeIntegers(true);
  const row = stmt.get(table) as { seq: bigint } | undefined;
  return row?.seq;
}

function pickTempTableName(existingNames: Set<string>, baseName: string): string {
  let candidate = `__darang_new_${baseName}_${Date.now()}`;
  let suffix = 0;
  while (existingNames.has(candidate.toLowerCase())) {
    candidate = `__darang_new_${baseName}_${Date.now()}_${suffix++}`;
  }
  return candidate;
}

async function readLiveState(
  adapter: SQLiteAdapter,
  database: string,
  sch: string,
  oldName: string,
  newName: string
): Promise<{
  liveDef: TableDefinition;
  liveSchema: SqliteLiveSchema;
  triggers: SqliteSchemaObject[];
}> {
  const db = adapter.requireDb();
  const [columns, indexes, foreignKeys, checks, tables] = await Promise.all([
    adapter.getColumns(database, oldName),
    adapter.getIndexes(database, oldName),
    adapter.getForeignKeys(database, oldName),
    adapter.getCheckConstraints(database, oldName),
    adapter.getTables(database)
  ]);

  const oldTable = tables.find(t => t.name === oldName);
  if (oldTable?.isVirtual) {
    throw new Error(
      `"${oldName}" is a virtual table (USING ${oldTable.virtualModule ?? '?'}). ` +
        `Its structure can't be edited here — drop and recreate it with CREATE VIRTUAL TABLE.`
    );
  }

  const masterRows = db
    .prepare(
      `SELECT type, name, tbl_name, sql FROM ${q(sch)}.sqlite_master WHERE type IN ('table', 'index', 'trigger', 'view')`
    )
    .all() as Array<{ type: string; name: string; tbl_name: string; sql: string | null }>;

  const createTableSql =
    masterRows.find(r => r.type === 'table' && r.name === oldName)?.sql ?? undefined;

  const liveIndexes: SqliteSchemaObject[] = [];
  const triggers: SqliteSchemaObject[] = [];
  const otherTriggers: SqliteSchemaObject[] = [];
  const views: SqliteSchemaObject[] = [];
  const realTableNames: string[] = [];
  const existingNamesLower = new Set<string>();

  for (const r of masterRows) {
    existingNamesLower.add(r.name.toLowerCase());
    if (r.type === 'table' && !r.name.startsWith('sqlite_')) {
      const info = tables.find(t => t.name === r.name);
      if (!info?.isVirtual) realTableNames.push(r.name);
    } else if (r.type === 'index' && r.tbl_name === oldName && r.sql) {
      liveIndexes.push({ name: r.name, sql: r.sql });
    } else if (r.type === 'trigger' && r.sql) {
      // A trigger keeps the table name in the case it was written with.
      if (r.tbl_name.toLowerCase() === oldName.toLowerCase())
        triggers.push({ name: r.name, sql: r.sql });
      else otherTriggers.push({ name: r.name, sql: r.sql });
    } else if (r.type === 'view' && r.sql) {
      views.push({ name: r.name, sql: r.sql });
    }
  }

  const referencingFks = readReferencingFks(db, sch, oldName, realTableNames);
  const autoIncrementSeq = readSequenceValue(db, sch, oldName);
  const tempTableName = pickTempTableName(existingNamesLower, newName);

  const liveDef: TableDefinition = {
    name: oldName,
    columns: columns.map(c => ({
      ...c,
      originalName: c.name,
      isUnique: c.isUnique ?? false,
      isGenerated: c.isGenerated ?? false
    })),
    indexes: indexes.map(i => ({
      name: i.name,
      columns: i.columns,
      unique: i.unique,
      indexType: (i.type || 'BTREE') as IndexDefinition['indexType'],
      isPrimary: isSqliteFamilyPrimaryIndex(i),
      predicate: i.predicate,
      descending: i.descending,
      expressions: i.expressions,
      createOptions: i.createOptions
    })),
    foreignKeys: groupForeignKeys(foreignKeys),
    checks,
    tableOptions: createTableSql,
    withoutRowid: oldTable?.withoutRowid,
    strict: oldTable?.strict
  };

  const liveSchema: SqliteLiveSchema = {
    createTableSql,
    indexes: liveIndexes,
    triggers,
    views,
    otherTriggers,
    referencingFks,
    autoIncrementSeq,
    schema: sch === 'main' ? undefined : sch,
    tempTableName,
    canDisableForeignKeys: true
  };

  return { liveDef, liveSchema, triggers };
}

/** A statement without a schema would reach the temporary table instead of the one of the file. */
function assertNoTempTwin(db: Database.Database, sch: string, table: string): void {
  if (sch === 'temp') return;
  const twin = db
    .prepare(
      `SELECT 1 FROM temp.sqlite_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`
    )
    .get(table);
  if (twin === undefined) return;
  throw new Error(
    `There is a temporary table "${table}" beside the one of the file. Drop the temporary one first, or connect again.`
  );
}

interface TableEditRun {
  plan: Exclude<SqliteEditPlan, { kind: 'noop' }>;
  sch: string;
  oldName: string;
  liveSchema: SqliteLiveSchema;
  triggers: SqliteSchemaObject[];
}

function runTableEdit(
  db: Database.Database,
  { plan, sch, oldName, liveSchema, triggers }: TableEditRun
): void {
  const schemaOpt = sch === 'main' ? undefined : sch;
  const prevFk = Number(db.pragma('foreign_keys', { simple: true }));
  const prevLegacy = Number(db.pragma('legacy_alter_table', { simple: true }));

  if (plan.kind === 'alter') {
    try {
      db.exec('BEGIN TRANSACTION');
      for (const stmt of plan.statements) db.prepare(stmt).run();
      db.exec('COMMIT');
    } finally {
      if (db.inTransaction) db.exec('ROLLBACK');
      db.pragma(`legacy_alter_table = ${prevLegacy ? 'ON' : 'OFF'}`);
      db.pragma(`foreign_keys = ${prevFk ? 'ON' : 'OFF'}`);
    }
    return;
  }

  // Section-7 rebuild: snapshot pre-existing FK violations so old violations do not block,
  // toggle foreign_keys OFF outside the transaction, and restore every PRAGMA in `finally`.
  const childTables = [
    ...new Set(
      (liveSchema.referencingFks ?? [])
        .map(f => f.table)
        .filter(t => t.toLowerCase() !== oldName.toLowerCase())
    )
  ];
  const selfCheckBefore = readFkCheck(db, sch, oldName);
  const tempTrigger = db
    .prepare(
      `SELECT name FROM temp.sqlite_master WHERE type = 'trigger' AND tbl_name = ? COLLATE NOCASE`
    )
    .pluck()
    .get(oldName);
  if (tempTrigger !== undefined) {
    throw new Error(
      `Table "${oldName}" has the temporary trigger "${String(tempTrigger)}", which this change would drop. ` +
        `Drop the trigger first, or connect again.`
    );
  }

  const problemBefore = readSchemaProblem(db, sch, oldName);
  const childChecksBefore = new Map(childTables.map(t => [t, readFkCheck(db, sch, t)]));

  const normParent = (parent: string) =>
    parent.toLowerCase() === plan.targetTableName.toLowerCase()
      ? oldName.toLowerCase()
      : parent.toLowerCase();
  const selfKey = (r: FkCheckRow) => `${oldName.toLowerCase()}|${normParent(r.parent)}`;
  const childKey = (r: FkCheckRow) =>
    `${r.table.toLowerCase()}|${r.rowid ?? ''}|${normParent(r.parent)}|${r.fkid}`;

  db.pragma('foreign_keys = OFF');
  try {
    db.exec('BEGIN TRANSACTION');

    for (const stmt of plan.preRenameStatements) db.prepare(stmt).run();

    // If pre-renames ran, SQLite already rewrote triggers in sqlite_master to the new names.
    const triggersToReplay: SqliteSchemaObject[] = plan.needsTriggerRefresh
      ? (
          db
            .prepare(
              `SELECT name, sql FROM ${q(sch)}.sqlite_master WHERE type = 'trigger' AND tbl_name = ? COLLATE NOCASE AND sql IS NOT NULL`
            )
            .all(plan.targetTableName) as SqliteSchemaObject[]
        ).map(t => ({ name: t.name, sql: injectSchemaQualifier(t.sql, 'trigger', schemaOpt) }))
      : triggers.map((t, idx) => ({
          name: t.name,
          sql: plan.triggerStatements[idx] ?? injectSchemaQualifier(t.sql, 'trigger', schemaOpt)
        }));

    db.prepare(plan.createTempStatement).run();
    if (plan.copyStatement) db.prepare(plan.copyStatement).run();
    db.prepare(plan.dropOldStatement).run();

    db.pragma('legacy_alter_table = ON');
    db.prepare(plan.renameTempStatement).run();
    db.pragma(`legacy_alter_table = ${prevLegacy ? 'ON' : 'OFF'}`);

    for (const stmt of plan.indexStatements) db.prepare(stmt).run();

    for (const trg of triggersToReplay) {
      try {
        db.prepare(trg.sql).run();
      } catch (err) {
        throw new Error(
          `Table "${plan.targetTableName}" could not be altered: trigger "${trg.name}" could not ` +
            `be recreated (it likely references a column that was renamed or dropped in this ` +
            `edit): ${errorMessage(err)}. Fix or remove the trigger and try again.`
        );
      }
    }

    for (const stmt of plan.sequenceStatements) db.prepare(stmt).run();

    const problem = problemBefore === undefined && readSchemaProblem(db, sch, plan.targetTableName);
    if (problem) {
      throw new Error(
        `Table "${oldName}" could not be altered, because a view or trigger would no longer work: ${problem}. ` +
          `Change or drop that one first.`
      );
    }

    const selfViolation = hasNewFkViolations(
      selfCheckBefore,
      readFkCheck(db, sch, plan.targetTableName),
      selfKey
    );
    if (selfViolation) {
      throw new Error(
        `Foreign key check failed on "${plan.targetTableName}" after table edit: ${selfViolation}.`
      );
    }
    for (const child of childTables) {
      const childViolation = hasNewFkViolations(
        childChecksBefore.get(child)!,
        readFkCheck(db, sch, child),
        childKey
      );
      if (childViolation) {
        throw new Error(
          `Foreign key check failed on referencing table "${child}" after table edit: ${childViolation}.`
        );
      }
    }

    db.exec('COMMIT');
  } finally {
    if (db.inTransaction) db.exec('ROLLBACK');
    db.pragma(`legacy_alter_table = ${prevLegacy ? 'ON' : 'OFF'}`);
    db.pragma(`foreign_keys = ${prevFk ? 'ON' : 'OFF'}`);
  }
}

export const sqliteAdapterTableMixin: SQLiteAdapterTableMixin = {
  async createTable(
    this: SQLiteAdapter,
    database: string,
    definition: TableDefinition,
    _schema?: string
  ): Promise<void> {
    const db = this.requireDb();
    const sch = this.schemaFor(database);
    const stmts = createSqliteTableStatements(definition, {
      schema: sch === 'main' ? undefined : sch
    });
    this.explainingLocks(() => {
      for (const sql of stmts) db.prepare(sql).run();
    });
  },

  async dropTable(
    this: SQLiteAdapter,
    database: string,
    table: string,
    _schema?: string
  ): Promise<void> {
    const sch = this.schemaFor(database);
    // Without the schema a temporary table of this name would go instead.
    const drop = `DROP TABLE IF EXISTS ${q(sch)}.${q(table)}`;
    this.explainingLocks(() => this.requireDb().prepare(drop).run());
  },

  async editTable(
    this: SQLiteAdapter,
    database: string,
    oldName: string,
    definition: TableDefinition,
    _schema?: string
  ): Promise<void> {
    const db = this.requireDb();

    // `PRAGMA foreign_keys` is a silent no-op inside an active transaction, so editing a table
    // while the user holds an open transaction cannot run safely.
    if (db.inTransaction) {
      throw new Error(
        `Cannot edit table "${oldName}" while a transaction is open. ` +
          `Commit or roll back the open transaction first.`
      );
    }

    const sch = this.schemaFor(database);
    assertNoTempTwin(db, sch, oldName);
    const { liveDef, liveSchema, triggers } = await readLiveState(
      this,
      database,
      sch,
      oldName,
      definition.name
    );

    const plan = planSqliteTableEdit(definition, liveDef, liveSchema);
    if (plan.kind === 'noop') return;

    try {
      this.explainingLocks(() => runTableEdit(db, { plan, sch, oldName, liveSchema, triggers }));
    } catch (err) {
      // A row the new table refuses is reported under the name of the copy.
      if (err instanceof Error && liveSchema.tempTableName) {
        err.message = err.message.replaceAll(liveSchema.tempTableName, definition.name);
      }
      throw err;
    }
  }
};
