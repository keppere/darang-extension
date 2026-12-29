// ──────────────────────────────────────────────
// PostgreSQLAdapter — Table management: createTable, dropTable, editTable.
// ──────────────────────────────────────────────

import type {
  TableDefinition,
  ForeignKeyDefinition,
  ForeignKeyInfo,
  IndexDefinition,
  PartitionedTableInfo
} from '@shared/types/query.types';
import type { PostgreSQLAdapter } from './PostgreSQLAdapter';
import {
  createTableStatements,
  editTableStatements
} from '@ext/dialect-postgresql/shared/postgresTableDdl';
import { log as rootLog } from '@host/worker/log';

const log = rootLog.child('postgresql');

export interface PostgreSQLAdapterTableMixin {
  createTable(database: string, definition: TableDefinition, schema?: string): Promise<void>;
  dropTable(database: string, table: string, schema?: string): Promise<void>;
  editTable(
    database: string,
    oldName: string,
    definition: TableDefinition,
    schema?: string
  ): Promise<void>;
  getPartitionInfo(database: string, table: string, schema?: string): Promise<PartitionedTableInfo>;
  createTablePartition(
    database: string,
    parentTable: string,
    partitionName: string,
    forValuesClause: string,
    schema?: string
  ): Promise<void>;
  dropTablePartition(
    database: string,
    parentTable: string,
    partitionName: string,
    schema?: string
  ): Promise<void>;
}

/** Rows of `getForeignKeys` (one per column) as one definition per constraint. */
function groupForeignKeys(rows: ForeignKeyInfo[]): ForeignKeyDefinition[] {
  const byName = new Map<string, ForeignKeyDefinition>();
  for (const row of rows) {
    const known = byName.get(row.name);
    if (known) {
      known.columns.push(row.column);
      known.referencedColumns.push(row.referencedColumn);
      continue;
    }
    byName.set(row.name, {
      name: row.name,
      columns: [row.column],
      referencedSchema: row.referencedSchema,
      referencedTable: row.referencedTable,
      referencedColumns: [row.referencedColumn],
      onUpdate: row.onUpdate as ForeignKeyDefinition['onUpdate'],
      onDelete: row.onDelete as ForeignKeyDefinition['onDelete']
    });
  }
  return [...byName.values()];
}

/** The table as the catalog has it now, in the shape the editor sends. */
async function readTableDefinition(
  adapter: PostgreSQLAdapter,
  database: string,
  name: string,
  schema: string
): Promise<{ definition: TableDefinition; primaryKeyName?: string }> {
  // One after the other: inside the save's transaction every query runs on one client, which
  // cannot run two at once.
  const columns = await adapter.getColumns(database, name, schema);
  const indexes = await adapter.getIndexes(database, name, schema);
  const foreignKeys = await adapter.getForeignKeys(database, name, schema);
  const checks = await adapter.getCheckConstraints(database, name, schema);
  const exclusions = await adapter.getExclusionConstraints(database, name, schema);
  const details = await adapter.query<{ comment: string | null; pk: string | null }>(
    `SELECT obj_description(c.oid, 'pg_class') AS comment,
            (SELECT conname FROM pg_constraint WHERE conrelid = c.oid AND contype = 'p') AS pk
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = $1 AND c.relname = $2`,
    [schema, name],
    database
  );
  const primaryKeyName = details.rows[0]?.pk ?? undefined;
  return {
    primaryKeyName,
    definition: {
      name,
      comment: details.rows[0]?.comment ?? undefined,
      columns: columns.map(c => ({ ...c, isUnique: c.isUnique ?? false })),
      indexes: indexes.map(i => ({
        ...i,
        indexType: i.type as IndexDefinition['indexType'],
        isPrimary: i.name.endsWith('_pkey')
      })),
      foreignKeys: groupForeignKeys(foreignKeys),
      checks,
      exclusions
    }
  };
}

export const postgresqlAdapterTableMixin: PostgreSQLAdapterTableMixin = {
  async createTable(
    this: PostgreSQLAdapter,
    database: string,
    definition: TableDefinition,
    schema: string = 'public'
  ): Promise<void> {
    const [createTable, ...rest] = createTableStatements(definition, schema);
    try {
      await this.query(createTable, [], database);
    } catch (err) {
      log.error('CREATE TABLE failed', err, { database, schema, table: definition.name });
      throw err;
    }
    for (const statement of rest) await this.query(statement, [], database);
  },

  async dropTable(
    this: PostgreSQLAdapter,
    database: string,
    table: string,
    schema: string = 'public'
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    await this.query(`DROP TABLE IF EXISTS ${q(schema)}.${q(table)}`, [], database);
  },

  async editTable(
    this: PostgreSQLAdapter,
    database: string,
    oldName: string,
    definition: TableDefinition,
    schema: string = 'public'
  ): Promise<void> {
    await this.beginTransaction(database);
    if (database && this.physicalDatabases.has(database)) {
      this.currentDatabase = database;
    }
    try {
      const live = await readTableDefinition(this, database, oldName, schema);
      const statements = editTableStatements(definition, live.definition, {
        schema,
        primaryKeyName: live.primaryKeyName
      });
      for (const statement of statements) await this.query(statement, [], database);
      await this.commit();
    } catch (err) {
      await this.rollback();
      throw err;
    }
  },

  async getPartitionInfo(
    this: PostgreSQLAdapter,
    database: string,
    table: string,
    schema: string = 'public'
  ): Promise<PartitionedTableInfo> {
    const strategySql = `
      SELECT pg_catalog.pg_get_partkeydef(c.oid) AS strategy_def
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_catalog.pg_partitioned_table pt ON pt.partrelid = c.oid
      WHERE n.nspname = $1 AND c.relname = $2
    `;
    const strategyResult = await this.query<{ strategy_def: string }>(
      strategySql,
      [schema, table],
      database
    );
    if (strategyResult.rows.length === 0) {
      return { isPartitioned: false, partitions: [] };
    }

    const partitionsSql = `
      SELECT
        child.relname AS name,
        pg_catalog.pg_get_expr(child.relpartbound, child.oid) AS bound
      FROM pg_catalog.pg_inherits inh
      JOIN pg_catalog.pg_class child ON child.oid = inh.inhrelid
      JOIN pg_catalog.pg_class parent ON parent.oid = inh.inhparent
      JOIN pg_catalog.pg_namespace n ON n.oid = parent.relnamespace
      WHERE n.nspname = $1 AND parent.relname = $2
      ORDER BY child.relname
    `;
    const partitionsResult = await this.query<{ name: string; bound: string }>(
      partitionsSql,
      [schema, table],
      database
    );

    return {
      isPartitioned: true,
      strategyDef: strategyResult.rows[0].strategy_def,
      partitions: partitionsResult.rows.map(r => ({ name: r.name, bound: r.bound }))
    };
  },

  async createTablePartition(
    this: PostgreSQLAdapter,
    database: string,
    parentTable: string,
    partitionName: string,
    forValuesClause: string,
    schema: string = 'public'
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    const sql = `CREATE TABLE ${q(schema)}.${q(partitionName)} PARTITION OF ${q(schema)}.${q(parentTable)} FOR VALUES ${forValuesClause}`;
    await this.query(sql, [], database);
  },

  async dropTablePartition(
    this: PostgreSQLAdapter,
    database: string,
    _parentTable: string,
    partitionName: string,
    schema: string = 'public'
  ): Promise<void> {
    // A PostgreSQL partition is itself a table; dropping that table removes the partition.
    const q = (n: string) => this.quoteIdentifier(n);
    await this.query(`DROP TABLE ${q(schema)}.${q(partitionName)}`, [], database);
  }
};
