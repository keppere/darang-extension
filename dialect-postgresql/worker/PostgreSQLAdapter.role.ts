// ──────────────────────────────────────────────
// PostgreSQL role/grant management — cluster-wide (not database-scoped), backed by pg_roles,
// pg_auth_members, and ACL introspection via aclexplode(). See PostgreSQLAdapter.ts for how
// this mixin is composed onto the adapter class.
// ──────────────────────────────────────────────

import type {
  RoleInfo,
  RoleDefinition,
  GrantInfo,
  GrantDefinition
} from '@shared/types/query.types';
import type { PostgreSQLAdapter } from './PostgreSQLAdapter';

export interface PostgreSQLAdapterRoleMixin {
  getRoles(this: PostgreSQLAdapter): Promise<RoleInfo[]>;
  createRole(this: PostgreSQLAdapter, definition: RoleDefinition): Promise<void>;
  editRole(this: PostgreSQLAdapter, name: string, definition: RoleDefinition): Promise<void>;
  dropRole(this: PostgreSQLAdapter, name: string): Promise<void>;
  getRoleGrants(this: PostgreSQLAdapter, database: string, role: string): Promise<GrantInfo[]>;
  grant(this: PostgreSQLAdapter, database: string, definition: GrantDefinition): Promise<void>;
  revoke(this: PostgreSQLAdapter, database: string, definition: GrantDefinition): Promise<void>;
}

/** Escapes a value for embedding as a single-quoted SQL string literal. */
function quoteLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Parses a Postgres array literal (e.g. `{role_a,role_b}`) into a JS string array. The `pg`
 * driver doesn't parse every array-typed column automatically — ARRAY(subquery) results in
 * particular come back as the raw literal — so callers reading an array column need this rather
 * than assuming the driver already did it.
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

function objectSql(this_: PostgreSQLAdapter, def: GrantDefinition, database: string): string {
  const q = (n: string) => this_.quoteIdentifier(n);
  switch (def.objectType) {
    case 'table':
      return `TABLE ${q(def.schema || 'public')}.${q(def.objectName)}`;
    case 'sequence':
      return `SEQUENCE ${q(def.schema || 'public')}.${q(def.objectName)}`;
    case 'schema':
      return `SCHEMA ${q(def.objectName)}`;
    case 'database':
      return `DATABASE ${q(def.objectName || database)}`;
  }
}

export const postgresqlAdapterRoleMixin: PostgreSQLAdapterRoleMixin = {
  async getRoles(this: PostgreSQLAdapter): Promise<RoleInfo[]> {
    const sql = `
      SELECT
        r.rolname AS name,
        r.rolsuper AS is_superuser,
        r.rolcanlogin AS can_login,
        r.rolcreatedb AS can_create_db,
        r.rolcreaterole AS can_create_role,
        r.rolreplication AS can_replicate,
        r.rolinherit AS inherit,
        r.rolconnlimit AS connection_limit,
        r.rolvaliduntil AS valid_until,
        ARRAY(
          SELECT m.rolname
          FROM pg_auth_members am
          JOIN pg_roles m ON m.oid = am.roleid
          WHERE am.member = r.oid
        ) AS member_of
      FROM pg_roles r
      WHERE r.rolname NOT LIKE 'pg\\_%'
      ORDER BY r.rolname;
    `;
    const res = await this.query<{
      name: string;
      is_superuser: boolean;
      can_login: boolean;
      can_create_db: boolean;
      can_create_role: boolean;
      can_replicate: boolean;
      inherit: boolean;
      connection_limit: number;
      valid_until: string | null;
      member_of: string[];
    }>(sql);
    return res.rows.map(r => ({
      name: r.name,
      isSuperuser: r.is_superuser,
      canLogin: r.can_login,
      canCreateDb: r.can_create_db,
      canCreateRole: r.can_create_role,
      canReplicate: r.can_replicate,
      inherit: r.inherit,
      connectionLimit: r.connection_limit,
      validUntil: r.valid_until ?? undefined,
      memberOf: parsePgTextArray(r.member_of)
    }));
  },

  async createRole(this: PostgreSQLAdapter, definition: RoleDefinition): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    const opts: string[] = [];
    opts.push(definition.canLogin ? 'LOGIN' : 'NOLOGIN');
    opts.push(definition.isSuperuser ? 'SUPERUSER' : 'NOSUPERUSER');
    opts.push(definition.canCreateDb ? 'CREATEDB' : 'NOCREATEDB');
    opts.push(definition.canCreateRole ? 'CREATEROLE' : 'NOCREATEROLE');
    opts.push(definition.canReplicate ? 'REPLICATION' : 'NOREPLICATION');
    opts.push(definition.inherit ? 'INHERIT' : 'NOINHERIT');
    if (definition.connectionLimit && definition.connectionLimit.trim()) {
      opts.push(`CONNECTION LIMIT ${parseInt(definition.connectionLimit, 10) || -1}`);
    }
    if (definition.password) {
      opts.push(`PASSWORD ${quoteLiteral(definition.password)}`);
    }
    if (definition.validUntil && definition.validUntil.trim()) {
      opts.push(`VALID UNTIL ${quoteLiteral(definition.validUntil)}`);
    }
    if (definition.memberOf && definition.memberOf.length > 0) {
      opts.push(`IN ROLE ${definition.memberOf.map(q).join(', ')}`);
    }
    await this.query(`CREATE ROLE ${q(definition.name)} WITH ${opts.join(' ')};`);
  },

  async editRole(this: PostgreSQLAdapter, name: string, definition: RoleDefinition): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    let currentName = name;

    if (definition.name && definition.name !== name) {
      await this.query(`ALTER ROLE ${q(currentName)} RENAME TO ${q(definition.name)};`);
      currentName = definition.name;
    }

    const opts: string[] = [];
    opts.push(definition.canLogin ? 'LOGIN' : 'NOLOGIN');
    opts.push(definition.isSuperuser ? 'SUPERUSER' : 'NOSUPERUSER');
    opts.push(definition.canCreateDb ? 'CREATEDB' : 'NOCREATEDB');
    opts.push(definition.canCreateRole ? 'CREATEROLE' : 'NOCREATEROLE');
    opts.push(definition.canReplicate ? 'REPLICATION' : 'NOREPLICATION');
    opts.push(definition.inherit ? 'INHERIT' : 'NOINHERIT');
    opts.push(`CONNECTION LIMIT ${parseInt(definition.connectionLimit || '-1', 10) || -1}`);
    if (definition.password) {
      opts.push(`PASSWORD ${quoteLiteral(definition.password)}`);
    }
    opts.push(
      `VALID UNTIL ${definition.validUntil && definition.validUntil.trim() ? quoteLiteral(definition.validUntil) : "'infinity'"}`
    );
    await this.query(`ALTER ROLE ${q(currentName)} WITH ${opts.join(' ')};`);

    // Group membership isn't part of ALTER ROLE ... WITH — diff against the current
    // membership and issue GRANT/REVOKE role statements for the difference.
    const roles = await this.getRoles();
    const current = roles.find(r => r.name === currentName);
    const oldMemberOf = new Set(current?.memberOf ?? []);
    const newMemberOf = new Set(definition.memberOf ?? []);

    for (const role of oldMemberOf) {
      if (!newMemberOf.has(role)) {
        await this.query(`REVOKE ${q(role)} FROM ${q(currentName)};`);
      }
    }
    for (const role of newMemberOf) {
      if (!oldMemberOf.has(role)) {
        await this.query(`GRANT ${q(role)} TO ${q(currentName)};`);
      }
    }
  },

  async dropRole(this: PostgreSQLAdapter, name: string): Promise<void> {
    await this.query(`DROP ROLE IF EXISTS ${this.quoteIdentifier(name)};`);
  },

  async getRoleGrants(
    this: PostgreSQLAdapter,
    database: string,
    role: string
  ): Promise<GrantInfo[]> {
    const tableGrantsSql = `
      SELECT
        grantee, table_schema AS schema, table_name AS object_name, privilege_type AS privilege,
        is_grantable = 'YES' AS is_grantable
      FROM information_schema.role_table_grants
      WHERE grantee = $1 AND table_schema NOT IN ('pg_catalog', 'information_schema')
      ORDER BY table_schema, table_name, privilege_type;
    `;
    const schemaGrantsSql = `
      SELECT r.rolname AS grantee, n.nspname AS object_name, a.privilege_type AS privilege,
        a.is_grantable
      FROM pg_namespace n,
        LATERAL aclexplode(COALESCE(n.nspacl, acldefault('n', n.nspowner))) a
      JOIN pg_roles r ON r.oid = a.grantee
      WHERE r.rolname = $1;
    `;
    const dbGrantsSql = `
      SELECT r.rolname AS grantee, d.datname AS object_name, a.privilege_type AS privilege,
        a.is_grantable
      FROM pg_database d,
        LATERAL aclexplode(COALESCE(d.datacl, acldefault('d', d.datdba))) a
      JOIN pg_roles r ON r.oid = a.grantee
      WHERE r.rolname = $1 AND d.datname = $2;
    `;

    const [tableRes, schemaRes, dbRes] = await Promise.all([
      this.query<{
        grantee: string;
        schema: string;
        object_name: string;
        privilege: string;
        is_grantable: boolean;
      }>(tableGrantsSql, [role], database),
      this.query<{
        grantee: string;
        object_name: string;
        privilege: string;
        is_grantable: boolean;
      }>(schemaGrantsSql, [role], database),
      this.query<{
        grantee: string;
        object_name: string;
        privilege: string;
        is_grantable: boolean;
      }>(dbGrantsSql, [role, database], database)
    ]);

    const grants: GrantInfo[] = [];
    for (const r of tableRes.rows) {
      grants.push({
        grantee: r.grantee,
        objectType: 'table',
        objectName: r.object_name,
        schema: r.schema,
        privilege: r.privilege,
        isGrantable: r.is_grantable
      });
    }
    for (const r of schemaRes.rows) {
      grants.push({
        grantee: r.grantee,
        objectType: 'schema',
        objectName: r.object_name,
        privilege: r.privilege,
        isGrantable: r.is_grantable
      });
    }
    for (const r of dbRes.rows) {
      grants.push({
        grantee: r.grantee,
        objectType: 'database',
        objectName: r.object_name,
        privilege: r.privilege,
        isGrantable: r.is_grantable
      });
    }
    return grants;
  },

  async grant(
    this: PostgreSQLAdapter,
    database: string,
    definition: GrantDefinition
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    const privilegesSql = definition.privileges.join(', ');
    const objectClause = objectSql(this, definition, database);
    const withOption = definition.withGrantOption ? ' WITH GRANT OPTION' : '';
    await this.query(
      `GRANT ${privilegesSql} ON ${objectClause} TO ${q(definition.grantee)}${withOption};`,
      [],
      database
    );
  },

  async revoke(
    this: PostgreSQLAdapter,
    database: string,
    definition: GrantDefinition
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    const privilegesSql = definition.privileges.join(', ');
    const objectClause = objectSql(this, definition, database);
    await this.query(
      `REVOKE ${privilegesSql} ON ${objectClause} FROM ${q(definition.grantee)};`,
      [],
      database
    );
  }
};
