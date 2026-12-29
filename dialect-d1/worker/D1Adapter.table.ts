// ──────────────────────────────────────────────
// D1Adapter — Table management: createTable, dropTable, editTable.
//
// Shares the SQLite-family planner for native ALTER TABLE and DDL-preserving rebuilds. Because
// Cloudflare D1 keeps foreign keys enforced and does not allow PRAGMA foreign_keys = OFF, any
// rebuild of a table referenced with a row-modifying ON DELETE action is refused up front.
// ──────────────────────────────────────────────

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
  type SqliteSchemaObject
} from '@ext/dialect-sqlite/shared/family/sqliteTableDdl';
import { quoteSqliteIdent } from '@ext/dialect-sqlite/shared/family/sqliteTokens';
import type { D1Adapter } from './D1Adapter';

const q = quoteSqliteIdent;

const DESTRUCTIVE_DELETE_ACTIONS = new Set(['CASCADE', 'SET NULL', 'SET DEFAULT']);

export interface D1AdapterTableMixin {
  createTable(database: string, definition: TableDefinition, schema?: string): Promise<void>;
  dropTable(database: string, table: string, schema?: string): Promise<void>;
  editTable(
    database: string,
    oldName: string,
    definition: TableDefinition,
    schema?: string
  ): Promise<void>;
}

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

async function readReferencingFks(
  adapter: D1Adapter,
  database: string,
  targetTable: string,
  allTableNames: string[]
): Promise<SqliteReferencingFk[]> {
  const targetLower = targetTable.toLowerCase();
  const out: SqliteReferencingFk[] = [];

  for (const tbl of allTableNames) {
    const [fkRes] = await adapter.execute(database, `PRAGMA foreign_key_list(${q(tbl)})`);
    const rows = (fkRes?.results ?? []) as Array<{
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

async function readSequenceValue(
  adapter: D1Adapter,
  database: string,
  table: string,
  hasSequenceTable: boolean
): Promise<number | undefined> {
  if (!hasSequenceTable) return undefined;
  try {
    const [res] = await adapter.execute(
      database,
      `SELECT seq FROM sqlite_sequence WHERE name = ?`,
      [table]
    );
    const row = res?.results?.[0] as { seq?: number } | undefined;
    return typeof row?.seq === 'number' ? row.seq : undefined;
  } catch {
    return undefined;
  }
}

async function readLiveState(
  adapter: D1Adapter,
  database: string,
  oldName: string,
  newName: string
): Promise<{ liveDef: TableDefinition; liveSchema: SqliteLiveSchema }> {
  const [columns, indexes, foreignKeys, checks, tables, masterRes] = await Promise.all([
    adapter.getColumns(database, oldName),
    adapter.getIndexes(database, oldName),
    adapter.getForeignKeys(database, oldName),
    adapter.getCheckConstraints(database, oldName),
    adapter.getTables(database),
    adapter.execute(
      database,
      `SELECT type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('table', 'index', 'trigger', 'view')`
    )
  ]);

  const masterRows = (masterRes[0]?.results ?? []) as Array<{
    type: string;
    name: string;
    tbl_name: string;
    sql: string | null;
  }>;

  const createTableSql =
    masterRows.find(r => r.type === 'table' && r.name === oldName)?.sql ?? undefined;
  const hasSequenceTable = masterRows.some(r => r.type === 'table' && r.name === 'sqlite_sequence');

  const liveIndexes: SqliteSchemaObject[] = [];
  const triggers: SqliteSchemaObject[] = [];
  const otherTriggers: SqliteSchemaObject[] = [];
  const views: SqliteSchemaObject[] = [];
  const realTableNames: string[] = [];
  const existingNamesLower = new Set<string>();

  for (const r of masterRows) {
    existingNamesLower.add(r.name.toLowerCase());
    if (r.type === 'table' && !r.name.startsWith('sqlite_') && !r.name.startsWith('_cf_')) {
      realTableNames.push(r.name);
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

  const [referencingFks, autoIncrementSeq] = await Promise.all([
    readReferencingFks(adapter, database, oldName, realTableNames),
    readSequenceValue(adapter, database, oldName, hasSequenceTable)
  ]);

  let tempTableName = `__darang_new_${newName}_${Date.now()}`;
  let suffix = 0;
  while (existingNamesLower.has(tempTableName.toLowerCase())) {
    tempTableName = `__darang_new_${newName}_${Date.now()}_${suffix++}`;
  }

  const oldTable = tables.find(t => t.name === oldName);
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
    tempTableName,
    canDisableForeignKeys: false
  };

  return { liveDef, liveSchema };
}

export const d1AdapterTableMixin: D1AdapterTableMixin = {
  async createTable(
    this: D1Adapter,
    database: string,
    definition: TableDefinition,
    _schema?: string
  ): Promise<void> {
    const stmts = createSqliteTableStatements(definition);
    await this.execute(database, stmts.join(';\n'));
  },

  async dropTable(
    this: D1Adapter,
    database: string,
    table: string,
    _schema?: string
  ): Promise<void> {
    await this.execute(database, `DROP TABLE IF EXISTS ${q(table)}`);
  },

  async editTable(
    this: D1Adapter,
    database: string,
    oldName: string,
    definition: TableDefinition,
    _schema?: string
  ): Promise<void> {
    const { liveDef, liveSchema } = await readLiveState(this, database, oldName, definition.name);
    const plan = planSqliteTableEdit(definition, liveDef, liveSchema);
    if (plan.kind === 'noop') return;

    if (plan.kind === 'alter') {
      const script = ['BEGIN TRANSACTION', ...plan.statements, 'COMMIT'].join(';\n');
      await this.execute(database, script);
      return;
    }

    // D1 cannot disable foreign_keys, so DROP TABLE during a rebuild would trigger ON DELETE
    // CASCADE / SET NULL / SET DEFAULT on referencing tables (including self-references).
    const hazardousTables = [
      ...new Set(
        (liveSchema.referencingFks ?? [])
          .filter(fk => DESTRUCTIVE_DELETE_ACTIONS.has(fk.onDelete.toUpperCase()))
          .map(fk => fk.table)
      )
    ];
    if (hazardousTables.length > 0) {
      throw new Error(
        `Cannot rebuild table "${oldName}" on D1: foreign keys cannot be disabled and dropping ` +
          `the table would modify or delete rows in ${hazardousTables.map(q).join(', ')}. ` +
          `Remove or change those foreign key ON DELETE actions first.`
      );
    }

    if (plan.needsTriggerRefresh && (liveSchema.triggers ?? []).length > 0) {
      throw new Error(
        `Cannot rename and rebuild table "${oldName}" in one step while it has triggers on D1. ` +
          `Rename the table or columns first, then apply the structural change.`
      );
    }

    const statements: string[] = [
      'BEGIN TRANSACTION',
      ...plan.preRenameStatements,
      plan.createTempStatement,
      ...(plan.copyStatement ? [plan.copyStatement] : []),
      plan.dropOldStatement,
      'PRAGMA legacy_alter_table = ON',
      plan.renameTempStatement,
      'PRAGMA legacy_alter_table = OFF',
      ...plan.indexStatements,
      ...plan.triggerStatements,
      ...plan.sequenceStatements,
      'COMMIT'
    ];

    try {
      await this.execute(database, statements.join(';\n'));
    } catch (err) {
      throw new Error(
        `Table "${plan.targetTableName}" could not be altered: ${errorMessage(err)}. If a ` +
          `trigger failed to recreate (it likely references a column that was renamed or ` +
          `dropped in this edit), fix or remove the trigger and try again.`
      );
    }
  }
};
