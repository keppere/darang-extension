// ──────────────────────────────────────────────
// DuckDBAdapter — schema inspection from the `duckdb_*()` catalog functions. Every query names its catalog
// (`database_name`) and schema: `duckdb_schemas().internal` is true even for a user's own `main`, so it is never
// used to decide what is a system object.
// A `database` argument is a catalog, or `catalog::schema`.
// ──────────────────────────────────────────────

import type {
  TableInfo,
  ColumnInfo,
  IndexInfo,
  ForeignKeyInfo,
  CheckConstraintDefinition,
  ViewDefinition
} from '@shared/types/query.types';
import type { DuckDBAdapter } from './DuckDBAdapter';
import { duckdbError } from '@ext/dialect-duckdb/shared';
import {
  parseCollations,
  parseIndexColumns,
  parseReferencedTable,
  parseStoredView,
  withoutOwnCast
} from './duckdbDdl';

const SYSTEM_SCHEMAS = new Set(['information_schema', 'pg_catalog']);

export interface DuckDBAdapterSchemaMixin {
  getDatabases(): Promise<string[]>;
  getCollations(): Promise<string[]>;
  createDatabase(name: string, collation?: string): Promise<void>;
  dropDatabase(name: string): Promise<void>;
  editDatabase(oldName: string, newName: string, collation?: string): Promise<void>;
  getSchemas(database: string, includeSystemSchemas?: boolean): Promise<string[]>;
  getTables(database: string, schema?: string): Promise<TableInfo[]>;
  getColumns(database: string, table: string, schema?: string): Promise<ColumnInfo[]>;
  getIndexes(database: string, table: string, schema?: string): Promise<IndexInfo[]>;
  getForeignKeys(database: string, table: string, schema?: string): Promise<ForeignKeyInfo[]>;
  getCheckConstraints(
    database: string,
    table: string,
    schema?: string
  ): Promise<CheckConstraintDefinition[]>;
  getPrimaryKeys(database: string, table: string, schema?: string): Promise<string[]>;
  getView(database: string, viewName: string, schema?: string): Promise<ViewDefinition>;
}

/** The catalog a `database` argument names; the connection's own file when it names none. */
export function resolveCatalog(adapter: { dbName: string }, database?: string): string {
  const name = database?.split('::')[0];
  return name || adapter.dbName;
}

/** The schema of a call: the explicit one, else the `::schema` half of `database`, else `main`. */
export function resolveSchemaName(database?: string, schema?: string): string {
  if (schema) return schema;
  const half = database?.includes('::') ? database.split('::')[1] : undefined;
  return half || 'main';
}

const orUndefined = <T>(v: T | null | undefined): T | undefined => (v === null ? undefined : v);

interface ConstraintRow {
  constraint_type: string;
  constraint_name: string | null;
  constraint_text: string | null;
  expression: string | null;
  constraint_column_names: string[] | null;
  referenced_table: string | null;
  referenced_column_names: string[] | null;
}

async function constraintsOf(
  adapter: DuckDBAdapter,
  catalog: string,
  schema: string,
  table: string,
  types: string[]
): Promise<ConstraintRow[]> {
  return adapter.metaRows<ConstraintRow>(
    `SELECT constraint_type, constraint_name, constraint_text, expression, constraint_column_names,
            referenced_table, referenced_column_names
       FROM duckdb_constraints()
      WHERE database_name = ? AND schema_name = ? AND table_name = ?
        AND constraint_type IN (${types.map(() => '?').join(', ')})
      ORDER BY constraint_index`,
    [catalog, schema, table, ...types]
  );
}

export const duckdbAdapterSchemaMixin: DuckDBAdapterSchemaMixin = {
  async getDatabases(this: DuckDBAdapter): Promise<string[]> {
    const rows = await this.metaRows<{ name: string }>(
      `SELECT database_name AS name FROM duckdb_databases() WHERE NOT internal ORDER BY database_name`
    );
    const names = rows.map(r => r.name);
    // The connection's own file leads; attached databases follow as siblings.
    return [...names.filter(n => n === this.dbName), ...names.filter(n => n !== this.dbName)];
  },

  async getCollations(this: DuckDBAdapter): Promise<string[]> {
    try {
      const rows = await this.metaRows<{ name: string }>(
        `SELECT collname AS name FROM pragma_collations() ORDER BY 1`
      );
      return rows.map(r => r.name);
    } catch {
      return [];
    }
  },

  async createDatabase(_name: string, _collation?: string): Promise<void> {
    throw duckdbError(
      'DUCKDB_UNSUPPORTED',
      'A DuckDB database is a file. Open a new .duckdb file to create one, or run ATTACH in a query.'
    );
  },

  async dropDatabase(_name: string): Promise<void> {
    throw duckdbError(
      'DUCKDB_UNSUPPORTED',
      'DuckDB databases are files: delete the file, or run DETACH.'
    );
  },

  async editDatabase(_oldName: string, _newName: string, _collation?: string): Promise<void> {
    throw duckdbError('DUCKDB_UNSUPPORTED', 'DuckDB does not support renaming a database.');
  },

  async getSchemas(
    this: DuckDBAdapter,
    database: string,
    includeSystemSchemas = false
  ): Promise<string[]> {
    const rows = await this.metaRows<{ name: string }>(
      `SELECT schema_name AS name FROM duckdb_schemas() WHERE database_name = ? ORDER BY schema_name`,
      [resolveCatalog(this, database)]
    );
    const names = rows.map(r => r.name);
    return includeSystemSchemas ? names : names.filter(n => !SYSTEM_SCHEMAS.has(n));
  },

  async getTables(this: DuckDBAdapter, database: string, schema?: string): Promise<TableInfo[]> {
    const catalog = resolveCatalog(this, database);
    const sch = resolveSchemaName(database, schema);
    const rows = await this.metaRows<{
      name: string;
      type: 'table' | 'view';
      row_count: number | string | null;
      comment: string | null;
    }>(
      `SELECT table_name AS name, 'table' AS type, estimated_size AS row_count, comment
         FROM duckdb_tables()
        WHERE database_name = ? AND schema_name = ? AND NOT internal AND NOT temporary
       UNION ALL
       SELECT view_name AS name, 'view' AS type, NULL AS row_count, comment
         FROM duckdb_views()
        WHERE database_name = ? AND schema_name = ? AND NOT internal AND NOT temporary
       ORDER BY name`,
      [catalog, sch, catalog, sch]
    );
    return rows.map(r => ({
      name: r.name,
      type: r.type,
      // `estimated_size` is the optimiser's estimate, not a count.
      rowCount: r.row_count === null ? undefined : Number(r.row_count),
      comment: orUndefined(r.comment)
    }));
  },

  async getColumns(
    this: DuckDBAdapter,
    database: string,
    table: string,
    schema?: string
  ): Promise<ColumnInfo[]> {
    const catalog = resolveCatalog(this, database);
    const sch = resolveSchemaName(database, schema);
    const [columns, keys, tables] = await Promise.all([
      this.metaRows<{
        column_name: string;
        data_type: string;
        is_nullable: boolean;
        column_default: string | null;
        comment: string | null;
        is_generated: boolean | null;
        generation_expression: string | null;
      }>(
        `SELECT column_name, data_type, is_nullable, column_default, comment, is_generated, generation_expression
           FROM duckdb_columns()
          WHERE database_name = ? AND schema_name = ? AND table_name = ?
          ORDER BY column_index`,
        [catalog, sch, table]
      ),
      constraintsOf(this, catalog, sch, table, ['PRIMARY KEY', 'UNIQUE']),
      this.metaRows<{ sql: string | null }>(
        `SELECT sql FROM duckdb_tables() WHERE database_name = ? AND schema_name = ? AND table_name = ?`,
        [catalog, sch, table]
      )
    ]);
    const collations = parseCollations(tables[0]?.sql);
    const primary = new Set(
      keys
        .filter(k => k.constraint_type === 'PRIMARY KEY')
        .flatMap(k => k.constraint_column_names ?? [])
    );
    // A column is "unique" on its own only through a single-column UNIQUE constraint.
    const unique = new Set(
      keys
        .filter(
          k => k.constraint_type === 'UNIQUE' && (k.constraint_column_names ?? []).length === 1
        )
        .flatMap(k => k.constraint_column_names ?? [])
    );
    return columns.map(c => {
      const generated = !!c.is_generated;
      // For a generated column DuckDB reports the expression in `column_default` too; it is not a default.
      const defaultValue = generated ? undefined : orUndefined(c.column_default);
      return {
        name: c.column_name,
        type: c.data_type,
        nullable: !!c.is_nullable,
        defaultValue,
        isPrimaryKey: primary.has(c.column_name),
        // DuckDB's idiom for a surrogate key is DEFAULT nextval('sequence'): the grid leaves such a column out of an INSERT.
        isAutoIncrement: !!defaultValue && /^\s*nextval\s*\(/i.test(defaultValue),
        comment: orUndefined(c.comment),
        collation: collations.get(c.column_name),
        isUnique: unique.has(c.column_name) || undefined,
        ...(generated
          ? {
              isGenerated: true,
              generationExpression: c.generation_expression
                ? withoutOwnCast(c.generation_expression, c.data_type)
                : undefined,
              generationType: 'VIRTUAL' as const
            }
          : {})
      };
    });
  },

  async getIndexes(
    this: DuckDBAdapter,
    database: string,
    table: string,
    schema?: string
  ): Promise<IndexInfo[]> {
    const catalog = resolveCatalog(this, database);
    const sch = resolveSchemaName(database, schema);
    const [explicit, keys] = await Promise.all([
      this.metaRows<{ index_name: string; is_unique: boolean; sql: string | null }>(
        `SELECT index_name, is_unique, sql FROM duckdb_indexes()
          WHERE database_name = ? AND schema_name = ? AND table_name = ? ORDER BY index_name`,
        [catalog, sch, table]
      ),
      constraintsOf(this, catalog, sch, table, ['PRIMARY KEY', 'UNIQUE'])
    ]);

    const out: IndexInfo[] = [];
    // Key constraints have an index behind them that `duckdb_indexes()` does not list.
    for (const k of keys) {
      const cols = k.constraint_column_names ?? [];
      const isPk = k.constraint_type === 'PRIMARY KEY';
      out.push({
        name: k.constraint_name || `${table}_${cols.join('_')}_${isPk ? 'pkey' : 'key'}`,
        columns: cols,
        unique: true,
        type: 'ART',
        origin: isPk ? 'pk' : 'u',
        isPrimaryKey: isPk || undefined,
        // The table editor re-creates it as a UNIQUE constraint, not as CREATE UNIQUE INDEX.
        isUniqueConstraint: !isPk || undefined
      });
    }
    for (const ix of explicit) {
      const parsed = parseIndexColumns(ix.sql);
      out.push({
        name: ix.index_name,
        columns: parsed.columns,
        unique: !!ix.is_unique,
        type: 'ART',
        origin: 'c',
        ...(parsed.expressions.some(Boolean) ? { expressions: parsed.expressions } : {})
      });
    }
    return out;
  },

  async getForeignKeys(
    this: DuckDBAdapter,
    database: string,
    table: string,
    schema?: string
  ): Promise<ForeignKeyInfo[]> {
    const catalog = resolveCatalog(this, database);
    const sch = resolveSchemaName(database, schema);
    const rows = await constraintsOf(this, catalog, sch, table, ['FOREIGN KEY']);
    const out: ForeignKeyInfo[] = [];
    for (const [n, fk] of rows.entries()) {
      const ref = parseReferencedTable(fk.constraint_text);
      const own = fk.constraint_column_names ?? [];
      const target = fk.referenced_column_names ?? [];
      own.forEach((column, i) => {
        out.push({
          name:
            fk.constraint_name || `${table}_${own.join('_')}_fkey${rows.length > 1 ? n + 1 : ''}`,
          column,
          referencedTable: ref?.table ?? fk.referenced_table ?? '',
          referencedColumn: target[i] ?? '',
          referencedSchema: ref?.schema ?? sch,
          // DuckDB enforces NO ACTION only.
          onDelete: 'NO ACTION',
          onUpdate: 'NO ACTION'
        });
      });
    }
    return out;
  },

  async getCheckConstraints(
    this: DuckDBAdapter,
    database: string,
    table: string,
    schema?: string
  ): Promise<CheckConstraintDefinition[]> {
    const catalog = resolveCatalog(this, database);
    const sch = resolveSchemaName(database, schema);
    const rows = await constraintsOf(this, catalog, sch, table, ['CHECK']);
    return rows.map((c, i) => ({
      name: c.constraint_name || `${table}_check${rows.length > 1 ? i + 1 : ''}`,
      expression:
        c.expression ?? c.constraint_text?.replace(/^CHECK\s*\(([\s\S]*)\)$/i, '$1') ?? '',
      enforced: true
    }));
  },

  async getPrimaryKeys(
    this: DuckDBAdapter,
    database: string,
    table: string,
    schema?: string
  ): Promise<string[]> {
    const catalog = resolveCatalog(this, database);
    const sch = resolveSchemaName(database, schema);
    const rows = await constraintsOf(this, catalog, sch, table, ['PRIMARY KEY']);
    return rows[0]?.constraint_column_names ?? [];
  },

  async getView(
    this: DuckDBAdapter,
    database: string,
    viewName: string,
    schema?: string
  ): Promise<ViewDefinition> {
    const catalog = resolveCatalog(this, database);
    const sch = resolveSchemaName(database, schema);
    const rows = await this.metaRows<{ sql: string | null }>(
      `SELECT sql FROM duckdb_views() WHERE database_name = ? AND schema_name = ? AND view_name = ?`,
      [catalog, sch, viewName]
    );
    if (rows.length === 0) {
      throw duckdbError('DUCKDB_CATALOG', `View "${sch}"."${viewName}" does not exist.`);
    }
    return { name: viewName, body: parseStoredView(rows[0].sql).body };
  }
};
