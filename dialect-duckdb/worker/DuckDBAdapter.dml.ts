// ──────────────────────────────────────────────
// DuckDBAdapter — row-level DML from the grid, and the editability metadata that lets the grid offer it.
//
// DuckDB reports no column origin, so a run works it out from its SELECT (duckdbRowOrigin.ts). A table
// is addressed as `catalog::schema` in `database`, the same string `USE` takes, so a write lands where the
// result came from. Values from the grid are mostly text: they are cast to the column's declared type in SQL,
// because a VARCHAR parameter does not fit every column (a BIT, a MAP, a nested value).
// ──────────────────────────────────────────────

import type { FieldInfo, EditabilityContext, TableEditContext } from '@shared/types/query.types';
import type { ColumnInfo } from '@shared/types/query.types';
import type { DuckDBAdapter } from './DuckDBAdapter';
import { resolveCatalog, resolveSchemaName } from './DuckDBAdapter.schema';
import { duckdbError, nestedValueJson } from '@ext/dialect-duckdb/shared';
import { literalColumnDefault } from '@shared/utils/columnDefault';

export interface DuckDBAdapterDmlMixin {
  updateRow(
    database: string,
    table: string,
    pkValues: Record<string, unknown>,
    columnValues: Record<string, unknown>
  ): Promise<{ affectedRows: number }>;
  deleteRow(
    database: string,
    table: string,
    pkValues: Record<string, unknown>
  ): Promise<{ affectedRows: number }>;
  insertRow(
    database: string,
    table: string,
    columnValues: Record<string, unknown>
  ): Promise<{ affectedRows: number; insertId?: number | string }>;
  buildEditabilityContext(fields: FieldInfo[]): Promise<EditabilityContext>;
}

/** Column types a text value needs no cast for. */
const TEXT_TYPE = /^(varchar|text|string|char|bpchar)(\(\d+\))?$/i;

interface Target {
  qualified: string;
  columns: Map<string, ColumnInfo>;
}

async function resolveTarget(
  adapter: DuckDBAdapter,
  database: string,
  table: string
): Promise<Target> {
  const catalog = resolveCatalog(adapter, database);
  const schema = resolveSchemaName(database);
  const columns = await adapter.getColumns(catalog, table, schema);
  if (columns.length === 0) {
    throw duckdbError('DUCKDB_NOT_FOUND', `Table ${schema}.${table} was not found.`);
  }
  const q = (name: string) => adapter.quoteIdentifier(name);
  return {
    qualified: `${q(catalog)}.${q(schema)}.${q(table)}`,
    columns: new Map(columns.map(c => [c.name, c]))
  };
}

/** A value as it is bound, and the SQL around it. */
interface BoundValue {
  sql: string;
  value: unknown;
}

/** Text headed for a non-text column goes through a cast to its type; every other value is bound as it is. */
function bound(column: ColumnInfo, value: unknown): BoundValue {
  const isNested =
    typeof value === 'object' &&
    value !== null &&
    !(value instanceof Uint8Array) &&
    !(value instanceof Date);
  const text = isNested ? JSON.stringify(value) : value;
  if (typeof text !== 'string' || TEXT_TYPE.test(column.type)) return { sql: '?', value: text };
  const { type } = column;
  const json = nestedValueJson(text, type);
  if (json !== null) return { sql: `CAST(CAST(? AS JSON) AS ${type})`, value: json };
  return { sql: `CAST(? AS ${type})`, value: text };
}

/** `name = value` for each entry, or an error for a column the table does not have. */
function boundColumns(target: Target, table: string, values: Record<string, unknown>) {
  return Object.entries(values).map(([name, value]) => {
    const column = target.columns.get(name);
    if (!column) throw unknownColumn(table, name);
    return { name, ...bound(column, value) };
  });
}

function unknownColumn(table: string, name: string) {
  return duckdbError('DUCKDB_NOT_FOUND', `Column ${name} does not exist in ${table}.`);
}

export const duckdbAdapterDmlMixin: DuckDBAdapterDmlMixin = {
  async updateRow(this: DuckDBAdapter, database, table, pkValues, columnValues) {
    if (Object.keys(pkValues).length === 0) {
      throw new Error(`Cannot update row: no primary key values provided for ${table}`);
    }
    if (Object.keys(columnValues).length === 0) return { affectedRows: 0 };

    const target = await resolveTarget(this, database, table);
    const sets = boundColumns(target, table, columnValues);
    const keys = boundColumns(target, table, pkValues);
    const [set, where] = [sets, keys].map(columns =>
      columns.map(c => `${this.quoteIdentifier(c.name)} = ${c.sql}`)
    );
    const result = await this.query(
      `UPDATE ${target.qualified} SET ${set.join(', ')} WHERE ${where.join(' AND ')}`,
      [...sets, ...keys].map(c => c.value),
      database
    );
    return { affectedRows: result.affectedRows ?? 0 };
  },

  async deleteRow(this: DuckDBAdapter, database, table, pkValues) {
    if (Object.keys(pkValues).length === 0) {
      throw new Error(`Cannot delete row: no primary key values provided for ${table}`);
    }
    const target = await resolveTarget(this, database, table);
    const keys = boundColumns(target, table, pkValues);
    const where = keys.map(c => `${this.quoteIdentifier(c.name)} = ${c.sql}`);
    const result = await this.query(
      `DELETE FROM ${target.qualified} WHERE ${where.join(' AND ')}`,
      keys.map(c => c.value),
      database
    );
    return { affectedRows: result.affectedRows ?? 0 };
  },

  async insertRow(this: DuckDBAdapter, database, table, columnValues) {
    const target = await resolveTarget(this, database, table);
    const entries = boundColumns(target, table, columnValues);
    // A single sequence-backed key is handed back so the grid can show the new row's id.
    const keys = [...target.columns.values()].filter(c => c.isPrimaryKey);
    const idColumn = keys.length === 1 && keys[0].isAutoIncrement ? keys[0].name : undefined;
    const returning = idColumn ? ` RETURNING ${this.quoteIdentifier(idColumn)}` : '';

    const sql = entries.length
      ? `INSERT INTO ${target.qualified} (${entries.map(c => this.quoteIdentifier(c.name)).join(', ')}) ` +
        `VALUES (${entries.map(c => c.sql).join(', ')})${returning}`
      : `INSERT INTO ${target.qualified} DEFAULT VALUES${returning}`;
    const result = await this.query(
      sql,
      entries.map(c => c.value),
      database
    );
    const insertId = idColumn
      ? (result.rows[0] as Record<string, number | string> | undefined)?.[idColumn]
      : undefined;
    return { affectedRows: idColumn ? result.rows.length : (result.affectedRows ?? 0), insertId };
  },

  async buildEditabilityContext(
    this: DuckDBAdapter,
    fields: FieldInfo[]
  ): Promise<EditabilityContext> {
    const lock = (): EditabilityContext => {
      for (const f of fields) f.isEditable = false;
      return { canEdit: false, canInsert: false, isJoinQuery: false, tables: {} };
    };

    // The run wrote on the fields which table and columns they show (duckdbRowOrigin.ts).
    const table = fields[0]?.orgTable;
    const [catalog, schema] = (fields[0]?.database ?? '').split('::');
    if (!table || !schema) return lock();
    const columns = await this.getColumns(catalog, table, schema);
    if (columns.length === 0) return lock();
    const origin = fields.map(f => f.orgName);

    const byName = new Map(columns.map(c => [c.name, c]));
    const pkColumns = columns.filter(c => c.isPrimaryKey).map(c => c.name);
    const mapped = new Set(origin.filter(o => o !== undefined));
    const pkInResult = pkColumns.length > 0 && pkColumns.every(pk => mapped.has(pk));

    const context: TableEditContext = {
      database: `${catalog}::${schema}`,
      pkColumns,
      pkInResult,
      autoIncrementColumns: new Set(columns.filter(c => c.isAutoIncrement).map(c => c.name)),
      generatedColumns: new Set(columns.filter(c => c.isGenerated).map(c => c.name))
    };

    fields.forEach((field, i) => {
      const name = origin[i];
      const column = name ? byName.get(name) : undefined;
      if (!name || !column) {
        field.isExpression = true;
        field.isEditable = false;
        return;
      }
      field.isPrimaryKey = column.isPrimaryKey;
      field.isAutoIncrement = column.isAutoIncrement;
      field.hasDefault = column.defaultValue !== undefined;
      const literal = literalColumnDefault(column.defaultValue);
      if (literal !== undefined) field.defaultValue = literal;
      field.isGenerated = column.isGenerated;
      field.isEditable = pkInResult && !column.isGenerated;
    });

    return {
      canEdit: fields.some(f => f.isEditable === true),
      canInsert: pkInResult,
      isJoinQuery: false,
      tables: { [table]: context }
    };
  }
};
