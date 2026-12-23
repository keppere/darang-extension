// ──────────────────────────────────────────────
// PostgreSQL extension management — database-scoped, backed by pg_extension and
// pg_available_extensions. See PostgreSQLAdapter.ts for how this mixin is composed onto the
// adapter class.
// ──────────────────────────────────────────────

import type { ExtensionInfo, AvailableExtensionInfo } from '@shared/types/query.types';
import type { PostgreSQLAdapter } from './PostgreSQLAdapter';

export interface PostgreSQLAdapterExtensionMixin {
  getExtensions(this: PostgreSQLAdapter, database: string): Promise<ExtensionInfo[]>;
  getAvailableExtensions(
    this: PostgreSQLAdapter,
    database: string
  ): Promise<AvailableExtensionInfo[]>;
  createExtension(
    this: PostgreSQLAdapter,
    database: string,
    name: string,
    schema?: string
  ): Promise<void>;
  dropExtension(this: PostgreSQLAdapter, database: string, name: string): Promise<void>;
}

export const postgresqlAdapterExtensionMixin: PostgreSQLAdapterExtensionMixin = {
  async getExtensions(this: PostgreSQLAdapter, database: string): Promise<ExtensionInfo[]> {
    const sql = `
      SELECT e.extname AS name, e.extversion AS version, n.nspname AS schema,
        d.description AS comment
      FROM pg_catalog.pg_extension e
      JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
      LEFT JOIN pg_catalog.pg_description d
        ON d.objoid = e.oid AND d.classoid = 'pg_extension'::regclass
      ORDER BY e.extname;
    `;
    const res = await this.query<{
      name: string;
      version: string;
      schema: string;
      comment: string | null;
    }>(sql, [], database);
    return res.rows.map(r => ({
      name: r.name,
      version: r.version,
      schema: r.schema,
      comment: r.comment ?? undefined
    }));
  },

  async getAvailableExtensions(
    this: PostgreSQLAdapter,
    database: string
  ): Promise<AvailableExtensionInfo[]> {
    const sql = `
      SELECT a.name, a.default_version, a.comment, (e.extname IS NOT NULL) AS is_installed
      FROM pg_catalog.pg_available_extensions a
      LEFT JOIN pg_catalog.pg_extension e ON e.extname = a.name
      WHERE a.default_version IS NOT NULL
      ORDER BY a.name;
    `;
    const res = await this.query<{
      name: string;
      default_version: string;
      comment: string | null;
      is_installed: boolean;
    }>(sql, [], database);
    return res.rows.map(r => ({
      name: r.name,
      defaultVersion: r.default_version,
      comment: r.comment ?? undefined,
      isInstalled: r.is_installed
    }));
  },

  async createExtension(
    this: PostgreSQLAdapter,
    database: string,
    name: string,
    schema?: string
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    const schemaClause = schema ? ` SCHEMA ${q(schema)}` : '';
    await this.query(`CREATE EXTENSION IF NOT EXISTS ${q(name)}${schemaClause};`, [], database);
  },

  async dropExtension(this: PostgreSQLAdapter, database: string, name: string): Promise<void> {
    await this.query(`DROP EXTENSION IF EXISTS ${this.quoteIdentifier(name)};`, [], database);
  }
};
