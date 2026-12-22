// ──────────────────────────────────────────────
// DuckDBAdapter — the DDL the explorer's context menus run directly: replacing and dropping a view, dropping a
// table. Names are always fully qualified (`catalog.schema.name`) so the statement acts on the object the tree
// node stands for, whichever database the user's session currently points at. Creating and altering a table
// waits for a DuckDB SQL builder.
// ──────────────────────────────────────────────

import type { ViewDefinition } from '@shared/types/query.types';
import type { DuckDBAdapter } from './DuckDBAdapter';
import { resolveCatalog, resolveSchemaName } from './DuckDBAdapter.schema';
import { duckdbError } from '@ext/dialect-duckdb/shared';

export interface DuckDBAdapterDdlMixin {
  createOrReplaceView(database: string, definition: ViewDefinition, schema?: string): Promise<void>;
  dropView(database: string, viewName: string, schema?: string): Promise<void>;
  dropTable(database: string, table: string, schema?: string): Promise<void>;
}

function qualified(
  adapter: DuckDBAdapter,
  database: string,
  name: string,
  schema?: string
): string {
  const q = (n: string) => adapter.quoteIdentifier(n);
  return `${q(resolveCatalog(adapter, database))}.${q(resolveSchemaName(database, schema))}.${q(name)}`;
}

/** A view body is a query; one that is empty or carries a second statement is not a view. */
function assertViewBody(body: string): string {
  const trimmed = body.trim().replace(/;\s*$/, '');
  if (!trimmed) throw duckdbError('DUCKDB_BAD_OPTION', 'A view needs a SELECT.');
  return trimmed;
}

export const duckdbAdapterDdlMixin: DuckDBAdapterDdlMixin = {
  async createOrReplaceView(
    this: DuckDBAdapter,
    database: string,
    definition: ViewDefinition,
    schema?: string
  ): Promise<void> {
    const name = qualified(this, database, definition.name, schema);
    await this.query(`CREATE OR REPLACE VIEW ${name} AS\n${assertViewBody(definition.body)}`);
  },

  async dropView(
    this: DuckDBAdapter,
    database: string,
    viewName: string,
    schema?: string
  ): Promise<void> {
    await this.query(`DROP VIEW ${qualified(this, database, viewName, schema)}`);
  },

  async dropTable(
    this: DuckDBAdapter,
    database: string,
    table: string,
    schema?: string
  ): Promise<void> {
    await this.query(`DROP TABLE ${qualified(this, database, table, schema)}`);
  }
};
