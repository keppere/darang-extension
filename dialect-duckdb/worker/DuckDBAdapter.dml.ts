// ──────────────────────────────────────────────
// DuckDBAdapter — row-level DML from the grid, and the editability metadata that lets the grid offer it.
//
// DuckDB reports no column origin, so editability is worked out from the SELECT (duckdbEditSource.ts). A table
// is addressed as `catalog::schema` in `database`, the same string `USE` takes, so a write lands where the
// result came from. Values from the grid are mostly text: they are cast to the column's declared type in SQL,
// because DuckDB will not compare a VARCHAR parameter with an INTEGER column.
// ──────────────────────────────────────────────

import type { FieldInfo, EditabilityContext, TableEditContext } from '@shared/types/query.types';
import type { ColumnInfo } from '@shared/types/query.types';
import type { DuckDBAdapter } from './DuckDBAdapter';
import { resolveCatalog, resolveSchemaName } from './DuckDBAdapter.schema';
import { mapResultColumns, parseEditSource } from './duckdbEditSource';
import { duckdbError } from '@ext/dialect-duckdb/shared';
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
  buildEditabilityContext(
    fields: FieldInfo[],
    databaseContext?: string,
    sql?: string
  ): Promise<EditabilityContext>;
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

/** `?` for a value the driver binds as it is, `CAST(? AS type)` for text headed for a non-text column. */
function placeholder(column: ColumnInfo | undefined, value: unknown): string {
  if (typeof value !== 'string' || !column || TEXT_TYPE.test(column.type)) return '?';
  if (/^MAP\s*\(/i.test(column.type.trim())) {
    return `CAST(CAST(? AS JSON) AS ${column.type})`;
  }
  return `CAST(? AS ${column.type})`;
}

function unknownColumn(table: string, name: string) {
  return duckdbError('DUCKDB_NOT_FOUND', `Column ${name} does not exist in ${table}.`);
}

export const duckdbAdapterDmlMixin: DuckDBAdapterDmlMixin = {
  async updateRow(this: DuckDBAdapter, database, table, pkValues, columnValues) {
    const pks = Object.entries(pkValues);
    if (pks.length === 0) {
      throw new Error(`Cannot update row: no primary key values provided for ${table}`);
    }
    const sets = Object.entries(columnValues);
    if (sets.length === 0) return { affectedRows: 0 };

    const target = await resolveTarget(this, database, table);
    const q = (name: string) => this.quoteIdentifier(name);
    const part = ([name, value]: [string, unknown]) => {
      const column = target.columns.get(name);
      if (!column) throw unknownColumn(table, name);
      return `${q(name)} = ${placeholder(column, value)}`;
    };
    const sql = `UPDATE ${target.qualified} SET ${sets.map(part).join(', ')} WHERE ${pks.map(part).join(' AND ')}`;
    const result = await this.query(
      sql,
      [...sets, ...pks].map(([, v]) => v) as unknown[],
      database
    );
    return { affectedRows: result.affectedRows ?? 0 };
  },

  async deleteRow(this: DuckDBAdapter, database, table, pkValues) {
    const pks = Object.entries(pkValues);
    if (pks.length === 0) {
      throw new Error(`Cannot delete row: no primary key values provided for ${table}`);
    }
    const target = await resolveTarget(this, database, table);
    const where = pks.map(([name, value]) => {
      const column = target.columns.get(name);
      if (!column) throw unknownColumn(table, name);
      return `${this.quoteIdentifier(name)} = ${placeholder(column, value)}`;
    });
    const result = await this.query(
      `DELETE FROM ${target.qualified} WHERE ${where.join(' AND ')}`,
      pks.map(([, v]) => v),
      database
    );
    return { affectedRows: result.affectedRows ?? 0 };
  },

  async insertRow(this: DuckDBAdapter, database, table, columnValues) {
    const target = await resolveTarget(this, database, table);
    const entries = Object.entries(columnValues);
    for (const [name] of entries) {
      if (!target.columns.has(name)) throw unknownColumn(table, name);
    }
    // A single sequence-backed key is handed back so the grid can show the new row's id.
    const keys = [...target.columns.values()].filter(c => c.isPrimaryKey);
    const idColumn = keys.length === 1 && keys[0].isAutoIncrement ? keys[0].name : undefined;
    const returning = idColumn ? ` RETURNING ${this.quoteIdentifier(idColumn)}` : '';

    const sql = entries.length
      ? `INSERT INTO ${target.qualified} (${entries.map(([n]) => this.quoteIdentifier(n)).join(', ')}) ` +
        `VALUES (${entries.map(([n, v]) => placeholder(target.columns.get(n), v)).join(', ')})${returning}`
      : `INSERT INTO ${target.qualified} DEFAULT VALUES${returning}`;
    const result = await this.query(
      sql,
      entries.map(([, v]) => v),
      database
    );
    const insertId = idColumn
      ? (result.rows[0] as Record<string, number | string> | undefined)?.[idColumn]
      : undefined;
    return { affectedRows: idColumn ? result.rows.length : (result.affectedRows ?? 0), insertId };
  },

  async buildEditabilityContext(
    this: DuckDBAdapter,
    fields: FieldInfo[],
    databaseContext?: string,
    sql?: string
  ): Promise<EditabilityContext> {
    const readOnly: EditabilityContext = {
      canEdit: false,
      canInsert: false,
      isJoinQuery: false,
      tables: {}
    };
    const lock = () => {
      for (const f of fields) f.isEditable = false;
      return readOnly;
    };

    const source = sql ? parseEditSource(sql) : null;
    if (!source) return lock();

    // Where the table lives: what the statement spells out, else the tab's catalog and schema.
    const [ctxCatalog, ctxSchema] = (databaseContext ?? '').split('::');
    const parts = [...source.parts];
    const table = parts.pop()!;
    const schema = parts.pop() || ctxSchema || 'main';
    const catalog = parts.pop() || ctxCatalog || this.dbName;

    // A view or a table function has no key to write back through.
    const found = await this.metaRows(
      `SELECT 1 FROM duckdb_tables() WHERE database_name = ? AND schema_name = ? AND table_name = ?`,
      [catalog, schema, table]
    );
    if (found.length === 0) return lock();

    const columns = await this.getColumns(catalog, table, schema);
    const origin = mapResultColumns(
      source,
      fields.map(f => f.name),
      columns.map(c => c.name)
    );
    if (!origin) return lock();

    const byName = new Map(columns.map(c => [c.name, c]));
    const pkColumns = columns.filter(c => c.isPrimaryKey).map(c => c.name);
    const mapped = new Set(origin.filter((o): o is string => o !== null));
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
      field.orgName = name;
      field.orgTable = table;
      field.database = context.database;
      field.isPrimaryKey = column.isPrimaryKey;
      field.isAutoIncrement = column.isAutoIncrement;
      field.hasDefault = column.defaultValue !== undefined;
      const literal = literalColumnDefault(column.defaultValue);
      if (literal !== undefined) field.defaultValue = literal;
      field.isGenerated = column.isGenerated;
      field.type = column.type;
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
