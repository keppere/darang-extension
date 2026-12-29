// ──────────────────────────────────────────────
// DuckDBAdapter — createTable and editTable.
//
// The SQL comes from src/utils/sql/duckdbTableDdl.ts, the same planner the Table Editor's preview uses. An edit
// reads the table's live definition first (never the editor's snapshot), then either ALTERs in place or rebuilds the
// table; everything runs in one transaction, because DuckDB's DDL is transactional and a half-applied rebuild
// would lose the table.
// ──────────────────────────────────────────────

import type {
  ColumnDefinition,
  ForeignKeyDefinition,
  TableDefinition
} from '@shared/types/query.types';
import {
  buildDuckdbCreateStatements,
  duckdbError,
  planDuckdbEdit,
  type SelfReferencingCopy
} from '@ext/dialect-duckdb/shared';
import type { DuckDBAdapter } from './DuckDBAdapter';
import { resolveCatalog, resolveSchemaName } from './DuckDBAdapter.schema';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/worker/log';

const log = rootLog.child('duckdb');

export interface DuckDBAdapterTableMixin {
  createTable(database: string, definition: TableDefinition, schema?: string): Promise<void>;
  editTable(
    database: string,
    oldName: string,
    definition: TableDefinition,
    schema?: string
  ): Promise<void>;
}

/** The table as the catalog holds it now, in the shape the planner compares against. */
export async function readTableDefinition(
  adapter: DuckDBAdapter,
  catalog: string,
  schema: string,
  table: string
): Promise<TableDefinition> {
  const [columns, indexes, fks, checks, tables, userTypes] = await Promise.all([
    adapter.getColumns(catalog, table, schema),
    adapter.getIndexes(catalog, table, schema),
    adapter.getForeignKeys(catalog, table, schema),
    adapter.getCheckConstraints(catalog, table, schema),
    adapter.getTables(catalog, schema),
    adapter
      .metaRows<{ schema_name: string; type_name: string; labels: unknown }>(
        `SELECT schema_name, type_name, labels FROM duckdb_types() WHERE database_name = ? AND NOT internal AND logical_type = 'ENUM'`,
        [catalog]
      )
      .catch(() => [])
  ]);
  if (columns.length === 0 || !tables.some(t => t.name === table && t.type === 'table')) {
    throw duckdbError('DUCKDB_NOT_FOUND', `Table ${schema}.${table} was not found.`);
  }

  const enumMap = new Map<string, string>();
  for (const t of userTypes) {
    const labels = Array.isArray(t.labels) ? t.labels : (t.labels as { items?: unknown[] })?.items;
    // Only the table's own schema, and a signature shared by two types stays inline (they cannot be told apart).
    if (t.type_name && t.schema_name === schema && Array.isArray(labels)) {
      const sig = 'ENUM(' + labels.map(l => `'${String(l).replace(/'/g, "''")}'`).join(', ') + ')';
      // Outside `main` the type has to be named with its schema, or a rebuilt table would not find it
      const named = schema === 'main' ? t.type_name : `"${schema}"."${t.type_name}"`;
      enumMap.set(sig, enumMap.has(sig) ? '' : named);
    }
  }

  const grouped = new Map<string, ForeignKeyDefinition>();
  for (const fk of fks) {
    const existing = grouped.get(fk.name);
    if (existing) {
      existing.columns.push(fk.column);
      existing.referencedColumns.push(fk.referencedColumn);
    } else {
      grouped.set(fk.name, {
        name: fk.name,
        columns: [fk.column],
        referencedTable: fk.referencedTable,
        referencedColumns: [fk.referencedColumn],
        referencedSchema: fk.referencedSchema,
        onUpdate: (fk.onUpdate || 'NO ACTION') as ForeignKeyDefinition['onUpdate'],
        onDelete: (fk.onDelete || 'NO ACTION') as ForeignKeyDefinition['onDelete']
      });
    }
  }

  return {
    name: table,
    columns: columns.map((c): ColumnDefinition => {
      const resolvedType = enumMap.get(c.type) || c.type;
      return {
        ...c,
        type: resolvedType,
        originalName: c.name,
        isUnique: c.isUnique ?? false,
        isAutoIncrement: false
      };
    }),
    indexes: indexes.map(i => ({
      name: i.name,
      columns: i.columns,
      unique: i.unique,
      indexType: 'BTREE' as const,
      isPrimary: !!i.isPrimaryKey,
      isUniqueConstraint: i.isUniqueConstraint,
      expressions: i.expressions
    })),
    foreignKeys: [...grouped.values()],
    checks,
    comment: tables.find(t => t.name === table)?.comment
  };
}

/** Brings back the rows of a table that refers to itself, the referenced ones first. */
async function copySelfReferencing(
  adapter: DuckDBAdapter,
  database: string,
  copy: SelfReferencingCopy
): Promise<void> {
  const countRemaining = async () => {
    const { rows } = await adapter.query<{ count: number }>(copy.remaining, [], database);
    return rows[0].count;
  };
  let remaining = await countRemaining();
  while (remaining > 0) {
    for (const statement of copy.step) await adapter.query(statement, [], database);
    const left = await countRemaining();
    if (left === remaining) {
      throw duckdbError(
        'DUCKDB_DEPENDENCY',
        `${left} rows of this table refer to each other in a circle, and DuckDB cannot write them back into a new table. Nothing was changed.`
      );
    }
    remaining = left;
  }
}

/** Runs the statements as one transaction, or refuses if one is open. */
export async function runInTransaction(
  adapter: DuckDBAdapter,
  database: string,
  statements: string[],
  selfReferencingCopy?: SelfReferencingCopy
): Promise<void> {
  if (adapter.inTransaction) {
    throw duckdbError(
      'DUCKDB_TRANSACTION_CONTEXT',
      'A transaction is open on this connection. Commit or roll it back before changing a table.'
    );
  }
  await adapter.beginTransaction(database);
  try {
    for (const statement of statements) {
      if (statement === selfReferencingCopy?.statement) {
        await copySelfReferencing(adapter, database, selfReferencingCopy);
      } else await adapter.query(statement, [], database);
    }
    await adapter.commit();
  } catch (err) {
    await bestEffort(adapter.rollback(), 'rollback after failed table change', log);
    throw err;
  }
}

/** The comments of the indexes that stay. The editor has no field for them, and an index that is made again has none. */
async function indexComments(
  adapter: DuckDBAdapter,
  { catalog, schema }: { catalog: string; schema: string },
  table: string,
  definition: TableDefinition
): Promise<string[]> {
  const rows = await adapter.metaRows<{ name: string; comment: string }>(
    `SELECT index_name AS name, comment FROM duckdb_indexes()
      WHERE database_name = ? AND schema_name = ? AND table_name = ? AND comment IS NOT NULL`,
    [catalog, schema, table]
  );
  const path = [catalog, schema].map(n => adapter.quoteIdentifier(n)).join('.');
  return rows
    .filter(row => definition.indexes.some(i => i.name === row.name))
    .map(
      row =>
        `COMMENT ON INDEX ${path}.${adapter.quoteIdentifier(row.name)} IS '${row.comment.replaceAll("'", "''")}'`
    );
}

function target(adapter: DuckDBAdapter, database: string, schema?: string) {
  return {
    catalog: resolveCatalog(adapter, database),
    schema: resolveSchemaName(database, schema)
  };
}

export const duckdbAdapterTableMixin: DuckDBAdapterTableMixin = {
  async createTable(this: DuckDBAdapter, database, definition, schema) {
    if (!definition.name.trim()) throw new Error('A table needs a name.');
    if (definition.columns.length === 0) throw new Error('A table needs at least one column.');
    await runInTransaction(
      this,
      database,
      buildDuckdbCreateStatements(definition, target(this, database, schema))
    );
  },

  async editTable(this: DuckDBAdapter, database, oldName, definition, schema) {
    const where = target(this, database, schema);
    const initial = await readTableDefinition(this, where.catalog, where.schema, oldName);
    const plan = planDuckdbEdit(definition, initial, where);
    if (plan.strategy === 'none') return;
    try {
      const keptComments = await indexComments(this, where, oldName, definition);
      await runInTransaction(
        this,
        database,
        [...plan.statements, ...keptComments],
        plan.selfReferencingCopy
      );
    } catch (err) {
      // DROP TABLE is refused while another table's foreign key points at this one.
      const message = (err as Error).message ?? '';
      const child = /main key table of the table "([^"]+)"/.exec(message);
      if (child) {
        throw duckdbError(
          'DUCKDB_DEPENDENCY',
          `Cannot rebuild "${oldName}": table "${child[1]}" has a foreign key that references it. ` +
            `Drop that foreign key first. Nothing was changed.`
        );
      }
      throw err;
    }
  }
};
