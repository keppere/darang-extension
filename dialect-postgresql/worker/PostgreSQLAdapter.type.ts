// ──────────────────────────────────────────────
// PostgreSQLAdapter — Custom types: enums (CREATE TYPE ... AS ENUM), composite types, and
// domains. Composite types and domains are read-only here — creating/altering them is left to
// raw SQL (see the explorer's "New Composite Type"/"New Domain" scaffolds) since they're rarer
// and don't warrant a bespoke editor the way enums do.
// ──────────────────────────────────────────────

import type { EnumTypeInfo, CompositeTypeInfo, DomainInfo } from '@shared/types/query.types';
import type { PostgreSQLAdapter } from './PostgreSQLAdapter';

export interface PostgreSQLAdapterTypeMixin {
  getEnumTypes(database: string, schema?: string): Promise<EnumTypeInfo[]>;
  createEnumType(database: string, name: string, values: string[], schema?: string): Promise<void>;
  addEnumValue(database: string, name: string, value: string, schema?: string): Promise<void>;
  renameEnumValue(
    database: string,
    name: string,
    oldValue: string,
    newValue: string,
    schema?: string
  ): Promise<void>;
  renameEnumType(
    database: string,
    oldName: string,
    newName: string,
    schema?: string
  ): Promise<void>;
  dropEnumType(database: string, name: string, schema?: string): Promise<void>;
  getCompositeTypes(database: string, schema?: string): Promise<CompositeTypeInfo[]>;
  getDomains(database: string, schema?: string): Promise<DomainInfo[]>;
}

export const postgresqlAdapterTypeMixin: PostgreSQLAdapterTypeMixin = {
  async getEnumTypes(
    this: PostgreSQLAdapter,
    database: string,
    schema: string = 'public'
  ): Promise<EnumTypeInfo[]> {
    const sql = `
      SELECT
        t.typname AS name,
        e.enumlabel AS value
      FROM pg_catalog.pg_type t
      JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
      JOIN pg_catalog.pg_enum e ON e.enumtypid = t.oid
      WHERE n.nspname = $1 AND t.typtype = 'e'
      ORDER BY t.typname, e.enumsortorder
    `;
    const result = await this.query<{ name: string; value: string }>(sql, [schema], database);

    const byName = new Map<string, EnumTypeInfo>();
    for (const row of result.rows) {
      if (!byName.has(row.name)) {
        byName.set(row.name, { name: row.name, schema, values: [] });
      }
      byName.get(row.name)!.values.push(row.value);
    }
    return [...byName.values()];
  },

  async createEnumType(
    this: PostgreSQLAdapter,
    database: string,
    name: string,
    values: string[],
    schema: string = 'public'
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    const labels = values.map(v => `'${v.replace(/'/g, "''")}'`).join(', ');
    const sql = `CREATE TYPE ${q(schema)}.${q(name)} AS ENUM (${labels})`;
    await this.query(sql, [], database);
  },

  async addEnumValue(
    this: PostgreSQLAdapter,
    database: string,
    name: string,
    value: string,
    schema: string = 'public'
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    const label = value.replace(/'/g, "''");
    // ALTER TYPE ... ADD VALUE cannot run inside a transaction block — this.query() only
    // wraps in a transaction when the adapter has one explicitly open (beginTransaction),
    // which callers of this method never do, so a plain autocommit statement is safe here.
    const sql = `ALTER TYPE ${q(schema)}.${q(name)} ADD VALUE '${label}'`;
    await this.query(sql, [], database);
  },

  async renameEnumValue(
    this: PostgreSQLAdapter,
    database: string,
    name: string,
    oldValue: string,
    newValue: string,
    schema: string = 'public'
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    const oldLabel = oldValue.replace(/'/g, "''");
    const newLabel = newValue.replace(/'/g, "''");
    const sql = `ALTER TYPE ${q(schema)}.${q(name)} RENAME VALUE '${oldLabel}' TO '${newLabel}'`;
    await this.query(sql, [], database);
  },

  async renameEnumType(
    this: PostgreSQLAdapter,
    database: string,
    oldName: string,
    newName: string,
    schema: string = 'public'
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    const sql = `ALTER TYPE ${q(schema)}.${q(oldName)} RENAME TO ${q(newName)}`;
    await this.query(sql, [], database);
  },

  async dropEnumType(
    this: PostgreSQLAdapter,
    database: string,
    name: string,
    schema: string = 'public'
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    await this.query(`DROP TYPE IF EXISTS ${q(schema)}.${q(name)}`, [], database);
  },

  async getCompositeTypes(
    this: PostgreSQLAdapter,
    database: string,
    schema: string = 'public'
  ): Promise<CompositeTypeInfo[]> {
    const sql = `
      SELECT
        t.typname AS name,
        a.attname AS field_name,
        pg_catalog.format_type(a.atttypid, a.atttypmod) AS field_type
      FROM pg_catalog.pg_type t
      JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
      JOIN pg_catalog.pg_class c ON c.oid = t.typrelid
      JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
      WHERE n.nspname = $1 AND t.typtype = 'c' AND c.relkind = 'c'
        AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY t.typname, a.attnum
    `;
    const result = await this.query<{ name: string; field_name: string; field_type: string }>(
      sql,
      [schema],
      database
    );

    const byName = new Map<string, CompositeTypeInfo>();
    for (const row of result.rows) {
      if (!byName.has(row.name)) {
        byName.set(row.name, { name: row.name, schema, fields: [] });
      }
      byName.get(row.name)!.fields.push({ name: row.field_name, type: row.field_type });
    }
    return [...byName.values()];
  },

  async getDomains(
    this: PostgreSQLAdapter,
    database: string,
    schema: string = 'public'
  ): Promise<DomainInfo[]> {
    const sql = `
      SELECT
        t.typname AS name,
        pg_catalog.format_type(t.typbasetype, t.typtypmod) AS base_type,
        t.typnotnull AS not_null,
        t.typdefault AS default_value,
        ARRAY(
          SELECT pg_catalog.pg_get_constraintdef(con.oid)
          FROM pg_catalog.pg_constraint con
          WHERE con.contypid = t.oid
        ) AS checks
      FROM pg_catalog.pg_type t
      JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
      WHERE n.nspname = $1 AND t.typtype = 'd'
      ORDER BY t.typname
    `;
    const result = await this.query<{
      name: string;
      base_type: string;
      not_null: boolean;
      default_value: string | null;
      checks: string[];
    }>(sql, [schema], database);

    return result.rows.map(r => ({
      name: r.name,
      schema,
      baseType: r.base_type,
      notNull: r.not_null,
      default: r.default_value || undefined,
      checks: r.checks || []
    }));
  }
};
