// ──────────────────────────────────────────────
// DuckDBAdapter — the DDL the explorer's context menus run directly: replacing and dropping a view, dropping a
// table. Names are always fully qualified (`catalog.schema.name`) so the statement acts on the object the tree
// node stands for, whichever database the user's session currently points at. Creating and altering a table
// waits for a DuckDB SQL builder.
// ──────────────────────────────────────────────

import type { ObjectSaveResult, ViewDefinition } from '@shared/types/query.types';
import type { DuckDBAdapter } from './DuckDBAdapter';
import { isExecutableSql } from './DuckDBAdapter.query';
import { parseStoredView } from './duckdbDdl';
import { splitStatements } from '@host/shared/sql';
import { resolveCatalog, resolveSchemaName } from './DuckDBAdapter.schema';
import { duckdbError } from '@ext/dialect-duckdb/shared';

export interface DuckDBAdapterDdlMixin {
  createOrReplaceView(
    database: string,
    definition: ViewDefinition,
    schema?: string,
    originalName?: string
  ): Promise<ObjectSaveResult>;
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
  if (splitStatements(trimmed, 'duckdb').filter(isExecutableSql).length !== 1) {
    throw duckdbError('DUCKDB_BAD_OPTION', 'A view is one SELECT. Take out the other statements.');
  }
  return trimmed;
}

/** What the editor does not show of the view it saves. */
async function storedView(
  adapter: DuckDBAdapter,
  database: string,
  name: string,
  schema?: string
): Promise<{ columns?: string; comment?: string }> {
  const [view] = await adapter.metaRows<{ sql: string; comment: string | null }>(
    `SELECT sql, comment FROM duckdb_views() WHERE database_name = ? AND schema_name = ? AND view_name = ?`,
    [resolveCatalog(adapter, database), resolveSchemaName(database, schema), name]
  );
  if (!view) return {};
  return { columns: parseStoredView(view.sql).columns, comment: view.comment ?? undefined };
}

export const duckdbAdapterDdlMixin: DuckDBAdapterDdlMixin = {
  async createOrReplaceView(
    this: DuckDBAdapter,
    database: string,
    definition: ViewDefinition,
    schema?: string,
    originalName?: string
  ): Promise<ObjectSaveResult> {
    const saved = qualified(this, database, definition.name, schema);
    const isRenamed = originalName !== undefined && originalName !== definition.name;
    const { columns, comment } = await storedView(
      this,
      database,
      originalName ?? definition.name,
      schema
    );
    const statements = [
      ...(isRenamed
        ? [
            `ALTER VIEW ${qualified(this, database, originalName, schema)} RENAME TO ${this.quoteIdentifier(definition.name)}`
          ]
        : []),
      `CREATE OR REPLACE VIEW ${saved}${columns ? ` (${columns})` : ''} AS\n${assertViewBody(definition.body)}`,
      // The engine drops the comment of a view it replaces.
      ...(comment ? [`COMMENT ON VIEW ${saved} IS '${comment.replaceAll("'", "''")}'`] : [])
    ];
    await this.beginTransaction();
    try {
      for (const statement of statements) await this.query(statement);
      await this.commit();
    } catch (err) {
      await this.rollback();
      throw err;
    }
    return { warnings: [], isRenamed };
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
