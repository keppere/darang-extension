// ──────────────────────────────────────────────
// PostgreSQL row-level security — table-scoped, backed by pg_class (enabled/forced flags) and
// the pg_policies view. See PostgreSQLAdapter.ts for how this mixin is composed onto the
// adapter class.
// ──────────────────────────────────────────────

import type { RlsPolicyInfo, RlsPolicyDefinition, RlsStatusInfo } from '@shared/types/query.types';
import type { PostgreSQLAdapter } from './PostgreSQLAdapter';

/**
 * Parses a Postgres array literal (e.g. `{public,app_user}`) into a JS string array — the `pg`
 * driver doesn't parse pg_policies.roles (a name[] column) into a real array in this codebase's
 * query path, so it arrives as the raw literal.
 */
function parsePgTextArray(value: unknown): string[] {
  if (Array.isArray(value)) return value as string[];
  if (typeof value !== 'string') return [];
  const inner = value.replace(/^\{/, '').replace(/\}$/, '');
  if (inner === '') return [];
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === '\\' && inQuotes) {
      current += inner[++i];
    } else if (ch === ',' && !inQuotes) {
      result.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current);
  return result;
}

export interface PostgreSQLAdapterRlsMixin {
  getRlsStatus(
    this: PostgreSQLAdapter,
    database: string,
    table: string,
    schema?: string
  ): Promise<RlsStatusInfo>;
  setRlsEnabled(
    this: PostgreSQLAdapter,
    database: string,
    table: string,
    enabled: boolean,
    forced: boolean,
    schema?: string
  ): Promise<void>;
  getPolicies(
    this: PostgreSQLAdapter,
    database: string,
    table: string,
    schema?: string
  ): Promise<RlsPolicyInfo[]>;
  createPolicy(
    this: PostgreSQLAdapter,
    database: string,
    table: string,
    definition: RlsPolicyDefinition,
    schema?: string
  ): Promise<void>;
  dropPolicy(
    this: PostgreSQLAdapter,
    database: string,
    table: string,
    name: string,
    schema?: string
  ): Promise<void>;
}

export const postgresqlAdapterRlsMixin: PostgreSQLAdapterRlsMixin = {
  async getRlsStatus(
    this: PostgreSQLAdapter,
    database: string,
    table: string,
    schema: string = 'public'
  ): Promise<RlsStatusInfo> {
    const sql = `
      SELECT c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname = $2
    `;
    const res = await this.query<{ enabled: boolean; forced: boolean }>(
      sql,
      [schema, table],
      database
    );
    if (res.rows.length === 0) return { enabled: false, forced: false };
    return { enabled: res.rows[0].enabled, forced: res.rows[0].forced };
  },

  async setRlsEnabled(
    this: PostgreSQLAdapter,
    database: string,
    table: string,
    enabled: boolean,
    forced: boolean,
    schema: string = 'public'
  ): Promise<void> {
    const qTable = `${this.quoteIdentifier(schema)}.${this.quoteIdentifier(table)}`;
    await this.query(
      `ALTER TABLE ${qTable} ${enabled ? 'ENABLE' : 'DISABLE'} ROW LEVEL SECURITY;`,
      [],
      database
    );
    await this.query(
      `ALTER TABLE ${qTable} ${forced ? 'FORCE' : 'NO FORCE'} ROW LEVEL SECURITY;`,
      [],
      database
    );
  },

  async getPolicies(
    this: PostgreSQLAdapter,
    database: string,
    table: string,
    schema: string = 'public'
  ): Promise<RlsPolicyInfo[]> {
    const sql = `
      SELECT
        policyname AS name,
        cmd AS command,
        permissive = 'PERMISSIVE' AS permissive,
        roles,
        qual AS using_expr,
        with_check AS with_check_expr
      FROM pg_policies
      WHERE schemaname = $1 AND tablename = $2
      ORDER BY policyname;
    `;
    const res = await this.query<{
      name: string;
      command: string;
      permissive: boolean;
      roles: string[];
      using_expr: string | null;
      with_check_expr: string | null;
    }>(sql, [schema, table], database);
    return res.rows.map(r => ({
      name: r.name,
      table,
      schema,
      command: r.command as RlsPolicyInfo['command'],
      permissive: r.permissive,
      roles: parsePgTextArray(r.roles),
      using: r.using_expr ?? undefined,
      withCheck: r.with_check_expr ?? undefined
    }));
  },

  async createPolicy(
    this: PostgreSQLAdapter,
    database: string,
    table: string,
    definition: RlsPolicyDefinition,
    schema: string = 'public'
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    const qTable = `${q(schema)}.${q(table)}`;
    const parts: string[] = [
      `CREATE POLICY ${q(definition.name)} ON ${qTable}`,
      `AS ${definition.permissive ? 'PERMISSIVE' : 'RESTRICTIVE'}`,
      `FOR ${definition.command}`,
      `TO ${definition.roles.length > 0 ? definition.roles.map(q).join(', ') : 'PUBLIC'}`
    ];
    if (definition.using && definition.using.trim()) {
      parts.push(`USING (${definition.using.trim()})`);
    }
    if (definition.withCheck && definition.withCheck.trim()) {
      parts.push(`WITH CHECK (${definition.withCheck.trim()})`);
    }
    await this.query(`${parts.join('\n  ')};`, [], database);
  },

  async dropPolicy(
    this: PostgreSQLAdapter,
    database: string,
    table: string,
    name: string,
    schema: string = 'public'
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    await this.query(`DROP POLICY ${q(name)} ON ${q(schema)}.${q(table)};`, [], database);
  }
};
