// ──────────────────────────────────────────────
// MySQLAdapter — Table management: createTable, dropTable, editTable.
// ──────────────────────────────────────────────

import type {
  TableDefinition,
  IndexDefinition,
  ForeignKeyInfo,
  ForeignKeyDefinition,
  PartitionedTableInfo
} from '@shared/types/query.types';
import type { MySQLAdapter } from './MySQLAdapter';
import { createTableStatement, editTableStatements } from '@ext/dialect-mysql/shared/mysqlTableDdl';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/worker/log';

const log = rootLog.child('mysql');

export interface MySQLAdapterTableMixin {
  createTable(database: string, definition: TableDefinition): Promise<void>;
  dropTable(database: string, table: string): Promise<void>;
  editTable(database: string, oldName: string, definition: TableDefinition): Promise<void>;
  getPartitionInfo(database: string, table: string): Promise<PartitionedTableInfo>;
  createTablePartition(
    database: string,
    parentTable: string,
    partitionName: string,
    forValuesClause: string
  ): Promise<void>;
  dropTablePartition(database: string, parentTable: string, partitionName: string): Promise<void>;
}

function groupForeignKeys(fks: ForeignKeyInfo[]): ForeignKeyDefinition[] {
  const map = new Map<string, ForeignKeyDefinition>();
  for (const fk of fks) {
    if (!map.has(fk.name)) {
      map.set(fk.name, {
        name: fk.name,
        columns: [fk.column],
        referencedSchema: fk.referencedSchema,
        referencedTable: fk.referencedTable,
        referencedColumns: [fk.referencedColumn],
        onUpdate: fk.onUpdate as ForeignKeyDefinition['onUpdate'],
        onDelete: fk.onDelete as ForeignKeyDefinition['onDelete']
      });
    } else {
      const existing = map.get(fk.name)!;
      existing.columns.push(fk.column);
      existing.referencedColumns.push(fk.referencedColumn);
    }
  }
  return Array.from(map.values());
}

/** The table as the catalog has it now, in the shape the editor sends. */
async function readTableDefinition(
  adapter: MySQLAdapter,
  database: string,
  name: string
): Promise<TableDefinition> {
  const [columns, indexes, foreignKeys, checks, tables] = await Promise.all([
    adapter.getColumns(database, name),
    adapter.getIndexes(database, name),
    adapter.getForeignKeys(database, name),
    adapter.getCheckConstraints(database, name),
    adapter.getTables(database)
  ]);
  const table = tables.find(t => t.name === name);
  if (table?.type === 'sequence') throw new Error(`Cannot edit sequence "${name}" as a table.`);
  return {
    name,
    columns: columns.map(c => ({ ...c, isUnique: c.isUnique ?? false })),
    indexes: indexes.map(({ type, ...index }) => ({
      ...index,
      indexType: type as IndexDefinition['indexType'],
      isPrimary: index.name === 'PRIMARY'
    })),
    foreignKeys: groupForeignKeys(foreignKeys),
    checks,
    engine: table?.engine,
    charset: table?.charset,
    collation: table?.collation,
    comment: table?.comment,
    autoIncrementStart: table?.autoIncrementStart,
    rowFormat: table?.rowFormat
  };
}

export const mysqlAdapterTableMixin: MySQLAdapterTableMixin = {
  async createTable(
    this: MySQLAdapter,
    database: string,
    definition: TableDefinition
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    await this.query(createTableStatement(definition, { isMariaDB: this.isMariaDB }), [], database);
    await bestEffort(
      this.query(`ANALYZE TABLE ${q(database)}.${q(definition.name)}`),
      'refresh table statistics',
      log
    );
  },

  async dropTable(this: MySQLAdapter, database: string, table: string): Promise<void> {
    await this.query(`DROP TABLE ${this.quoteIdentifier(database)}.${this.quoteIdentifier(table)}`);
  },

  async editTable(
    this: MySQLAdapter,
    database: string,
    oldName: string,
    definition: TableDefinition
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    const live = await readTableDefinition(this, database, oldName);
    const statements = editTableStatements(definition, live, { isMariaDB: this.isMariaDB });
    if (statements.length === 0) return;
    for (const statement of statements) await this.query(statement, [], database);
    await bestEffort(
      this.query(`ANALYZE TABLE ${q(database)}.${q(definition.name)}`),
      'refresh table statistics',
      log
    );
  },

  async getPartitionInfo(
    this: MySQLAdapter,
    database: string,
    table: string
  ): Promise<PartitionedTableInfo> {
    const result = await this.query<{
      partitionName: string | null;
      method: string | null;
      expression: string | null;
      description: string | null;
    }>(
      `SELECT
         PARTITION_NAME as partitionName,
         PARTITION_METHOD as method,
         PARTITION_EXPRESSION as expression,
         PARTITION_DESCRIPTION as description
       FROM information_schema.PARTITIONS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
         AND PARTITION_NAME IS NOT NULL
         AND SUBPARTITION_NAME IS NULL
       ORDER BY PARTITION_ORDINAL_POSITION`,
      [database, table]
    );

    if (result.rows.length === 0) {
      return { isPartitioned: false, partitions: [] };
    }

    const method = (result.rows[0].method ?? '').toUpperCase();
    const expression = result.rows[0].expression?.trim();
    const strategyDef = expression ? `${method} (${expression})` : method;
    // MySQL RANGE/LIST partitions are named and individually add/droppable; HASH/KEY are
    // managed only as a count (ADD PARTITION PARTITIONS n / COALESCE PARTITION n).
    const canAddPartition = method.includes('RANGE') || method.includes('LIST');

    const partitions = result.rows.map(r => {
      let bound = '—';
      if (r.description && r.description !== 'NULL') {
        if (method.includes('RANGE')) bound = `VALUES LESS THAN (${r.description})`;
        else if (method.includes('LIST')) bound = `VALUES IN (${r.description})`;
        else bound = r.description;
      }
      return { name: r.partitionName as string, bound };
    });

    return { isPartitioned: true, strategyDef, partitions, canAddPartition };
  },

  async createTablePartition(
    this: MySQLAdapter,
    database: string,
    parentTable: string,
    partitionName: string,
    forValuesClause: string
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    // `forValuesClause` is the user-entered bound, e.g. "LESS THAN (2025)" or "IN (1,2,3)".
    await this.query(
      `ALTER TABLE ${q(database)}.${q(parentTable)} ADD PARTITION (PARTITION ${q(partitionName)} VALUES ${forValuesClause})`
    );
  },

  async dropTablePartition(
    this: MySQLAdapter,
    database: string,
    parentTable: string,
    partitionName: string
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    await this.query(
      `ALTER TABLE ${q(database)}.${q(parentTable)} DROP PARTITION ${q(partitionName)}`
    );
  }
};
