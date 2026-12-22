// ──────────────────────────────────────────────
// PostgreSQLAdapter — View management.
// ──────────────────────────────────────────────

import type { ViewDefinition } from '@shared/types/query.types';
import type { PostgreSQLAdapter } from './PostgreSQLAdapter';

export interface PostgreSQLAdapterViewMixin {
  getView(database: string, viewName: string, schema?: string): Promise<ViewDefinition>;
  createOrReplaceView(database: string, definition: ViewDefinition, schema?: string): Promise<void>;
  dropView(database: string, viewName: string, schema?: string): Promise<void>;
  getMaterializedView(database: string, viewName: string, schema?: string): Promise<ViewDefinition>;
  createMaterializedView(
    database: string,
    definition: ViewDefinition,
    schema?: string
  ): Promise<void>;
  refreshMaterializedView(
    database: string,
    viewName: string,
    schema?: string,
    concurrently?: boolean
  ): Promise<void>;
  dropMaterializedView(database: string, viewName: string, schema?: string): Promise<void>;
  renameMaterializedView(
    database: string,
    oldName: string,
    newName: string,
    schema?: string
  ): Promise<void>;
}

export const postgresqlAdapterViewMixin: PostgreSQLAdapterViewMixin = {
  async getView(
    this: PostgreSQLAdapter,
    database: string,
    viewName: string,
    schema: string = 'public'
  ): Promise<ViewDefinition> {
    // information_schema.views.view_definition is NULL unless the connected role
    // owns the view, so system/extension views (pg_stat_statements, …) come back
    // empty. pg_get_viewdef() works for any view the role can see.
    const sql = `
      SELECT
        pg_catalog.pg_get_viewdef(c.oid, true) AS view_definition,
        (
          SELECT upper(option_value)
          FROM pg_catalog.pg_options_to_table(c.reloptions)
          WHERE option_name = 'check_option'
        ) AS check_option
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind = 'v'
      LIMIT 1
    `;
    const result = await this.query<{ view_definition: string; check_option: string | null }>(
      sql,
      [schema, viewName],
      database
    );
    // pg_get_viewdef() adds a trailing ';' — trim it so the body is a bare SELECT.
    const body = (result.rows[0]?.view_definition || '').trim().replace(/;$/, '');
    const opt = result.rows[0]?.check_option;
    const checkOption = opt === 'CASCADED' ? 'CASCADED' : opt === 'LOCAL' ? 'LOCAL' : 'NONE';
    return { name: viewName, body, checkOption };
  },

  async createOrReplaceView(
    this: PostgreSQLAdapter,
    database: string,
    definition: ViewDefinition,
    schema: string = 'public'
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    const schemaAndName = `${q(schema)}.${q(definition.name)}`;
    const checkOption =
      definition.checkOption && definition.checkOption !== 'NONE'
        ? ` WITH ${definition.checkOption} CHECK OPTION`
        : '';
    const sql = `CREATE OR REPLACE VIEW ${schemaAndName} AS ${definition.body}${checkOption}`;
    await this.query(sql, [], database);
  },

  async dropView(
    this: PostgreSQLAdapter,
    database: string,
    viewName: string,
    schema: string = 'public'
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    const schemaAndName = `${q(schema)}.${q(viewName)}`;
    await this.query(`DROP VIEW IF EXISTS ${schemaAndName}`, [], database);
  },

  async getMaterializedView(
    this: PostgreSQLAdapter,
    database: string,
    viewName: string,
    schema: string = 'public'
  ): Promise<ViewDefinition> {
    // pg_matviews.definition, like information_schema, is NULL for matviews the
    // connected role doesn't own — use pg_get_viewdef() so it always resolves.
    const sql = `
      SELECT pg_catalog.pg_get_viewdef(c.oid, true) AS definition
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind = 'm'
      LIMIT 1
    `;
    const result = await this.query<{ definition: string }>(sql, [schema, viewName], database);
    // pg_get_viewdef() adds a trailing ';' — trim it so it matches the body shape
    // getView() returns for regular views (a bare SELECT with no terminator).
    const body = (result.rows[0]?.definition || '').trim().replace(/;$/, '');
    return { name: viewName, body };
  },

  async createMaterializedView(
    this: PostgreSQLAdapter,
    database: string,
    definition: ViewDefinition,
    schema: string = 'public'
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    const schemaAndName = `${q(schema)}.${q(definition.name)}`;
    const withData = definition.withData === false ? 'WITH NO DATA' : 'WITH DATA';
    const sql = `CREATE MATERIALIZED VIEW ${schemaAndName} AS ${definition.body} ${withData}`;
    await this.query(sql, [], database);
  },

  async refreshMaterializedView(
    this: PostgreSQLAdapter,
    database: string,
    viewName: string,
    schema: string = 'public',
    concurrently: boolean = false
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    const schemaAndName = `${q(schema)}.${q(viewName)}`;
    const concurrentlyClause = concurrently ? 'CONCURRENTLY ' : '';
    await this.query(
      `REFRESH MATERIALIZED VIEW ${concurrentlyClause}${schemaAndName}`,
      [],
      database
    );
  },

  async dropMaterializedView(
    this: PostgreSQLAdapter,
    database: string,
    viewName: string,
    schema: string = 'public'
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    const schemaAndName = `${q(schema)}.${q(viewName)}`;
    await this.query(`DROP MATERIALIZED VIEW IF EXISTS ${schemaAndName}`, [], database);
  },

  async renameMaterializedView(
    this: PostgreSQLAdapter,
    database: string,
    oldName: string,
    newName: string,
    schema: string = 'public'
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    const schemaAndOldName = `${q(schema)}.${q(oldName)}`;
    await this.query(
      `ALTER MATERIALIZED VIEW ${schemaAndOldName} RENAME TO ${q(newName)}`,
      [],
      database
    );
  }
};
