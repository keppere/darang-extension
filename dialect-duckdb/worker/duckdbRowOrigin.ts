import type { DuckDBConnection } from '@duckdb/node-api';
import type { FieldInfo } from '@shared/types/query.types';
import { mapResultColumns, parseEditSource } from './duckdbEditSource';
import { bindParameters } from './duckdbValues';

/** The table whose rows a statement returns, and what each result column shows of it. */
export interface RowOrigin {
  catalog: string;
  schema: string;
  table: string;
  /** The table's columns in order. */
  columns: string[];
}

interface Relation {
  catalog: string;
  schema: string;
  name: string;
  kind: 'table' | 'view';
  isTemporary: boolean;
}

async function read<T>(conn: DuckDBConnection, sql: string, values: string[] = []): Promise<T[]> {
  const prepared = await conn.prepare(sql);
  bindParameters(prepared, values);
  return (await prepared.runAndReadAll()).getRowObjectsJson() as T[];
}

/**
 * Finds the table of a statement the way the engine does, on the connection that runs it: a temporary object hides a table of
 * the same name, and `USE` and `SET schema` say where a bare name is looked up. Undefined when the rows are not simply those of
 * one stored table; a temporary table is only in its own session, where a save does not run.
 */
export async function findRowOrigin(
  conn: DuckDBConnection,
  sql: string
): Promise<RowOrigin | undefined> {
  const source = parseEditSource(sql);
  if (!source) return undefined;
  const [table, second, first] = [...source.parts].reverse();
  const relations = await read<Relation>(
    conn,
    `SELECT database_name AS catalog, schema_name AS "schema", table_name AS name, 'table' AS kind, temporary AS "isTemporary"
       FROM duckdb_tables() WHERE lower(table_name) = lower(?)
     UNION ALL
     SELECT database_name, schema_name, view_name, 'view', temporary FROM duckdb_views() WHERE lower(view_name) = lower(?)`,
    [table, table]
  );
  if (relations.length === 0) return undefined;
  const [here] = await read<{ catalog: string; schema: string; path: string }>(
    conn,
    `SELECT current_database() AS catalog, current_schema() AS "schema", current_setting('search_path') AS path`
  );
  if (here.path.includes(',')) return undefined;

  const isAt = (r: Relation, catalog: string, schema: string) =>
    r.catalog.toLowerCase() === catalog.toLowerCase() &&
    r.schema.toLowerCase() === schema.toLowerCase();
  let found: Relation[];
  if (first !== undefined) found = relations.filter(r => isAt(r, first, second));
  else if (second !== undefined) {
    // `a.t` is the schema `a` here, or the table in the default schema of the database `a`.
    found = relations.filter(r => isAt(r, here.catalog, second) || isAt(r, second, 'main'));
  } else {
    const temporary = relations.filter(r => r.isTemporary);
    found =
      temporary.length > 0 ? temporary : relations.filter(r => isAt(r, here.catalog, here.schema));
  }
  if (found.length !== 1 || found[0].kind !== 'table' || found[0].isTemporary) return undefined;

  const [{ catalog, schema, name }] = found;
  const columns = await read<{ name: string }>(
    conn,
    `SELECT column_name AS name FROM duckdb_columns()
      WHERE database_name = ? AND schema_name = ? AND table_name = ? ORDER BY column_index`,
    [catalog, schema, name]
  );
  return { catalog, schema, table: name, columns: columns.map(c => c.name) };
}

/** Writes on each field which column it shows. The editability of the grid is worked out from this alone. */
export function markOrigin(fields: FieldInfo[], sql: string, origin: RowOrigin): void {
  const source = parseEditSource(sql);
  const shown = source && mapResultColumns(source, fields.length, origin.columns);
  if (!shown) return;
  fields.forEach((field, i) => {
    field.database = `${origin.catalog}::${origin.schema}`;
    field.orgTable = origin.table;
    field.orgName = shown[i] ?? undefined;
  });
}
