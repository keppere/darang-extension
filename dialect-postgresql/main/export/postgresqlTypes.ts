import { log } from '@host/main/log';
import { errorMessage } from '@shared/utils/errors';
import { quoteDouble, type DatabaseAdapter } from '@host/main/dialects';

export interface PostgresCustomType {
  name: string;
  schema: string;
  kind: 'enum' | 'composite' | 'domain';
  /** Enum values in order */
  enumValues?: string[];
  /** Composite fields: [{name, type}] */
  compositeFields?: { name: string; type: string }[];
  /** Domain base type + optional check constraint */
  domainBase?: string;
  domainNotNull?: boolean;
  domainDefault?: string | null;
  domainCheck?: string | null;
}

const SYSTEM_SCHEMAS = `('pg_catalog', 'information_schema', 'pg_toast')`;

async function loadEnums(
  adapter: DatabaseAdapter,
  database: string
): Promise<PostgresCustomType[]> {
  const sql = `
      SELECT t.typname AS type_name, n.nspname AS schema_name, e.enumlabel AS enum_value
      FROM pg_type t
      JOIN pg_enum e ON t.oid = e.enumtypid
      JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE n.nspname NOT IN ${SYSTEM_SCHEMAS}
      ORDER BY t.typname, e.enumsortorder;
    `;
  const res = await adapter.query(sql, [], database);
  const enumsMap = new Map<string, PostgresCustomType & { enumValues: string[] }>();
  for (const row of res.rows) {
    const key = `${row.schema_name}.${row.type_name}`;
    let entry = enumsMap.get(key);
    if (!entry) {
      entry = {
        name: row.type_name as string,
        schema: row.schema_name as string,
        kind: 'enum',
        enumValues: []
      };
      enumsMap.set(key, entry);
    }
    entry.enumValues.push(row.enum_value as string);
  }
  return [...enumsMap.values()];
}

async function loadComposites(
  adapter: DatabaseAdapter,
  database: string
): Promise<PostgresCustomType[]> {
  const sql = `
      SELECT
        t.typname   AS type_name,
        n.nspname   AS schema_name,
        a.attname   AS field_name,
        pg_catalog.format_type(a.atttypid, a.atttypmod) AS field_type
      FROM pg_type t
      JOIN pg_namespace n ON n.oid = t.typnamespace
      JOIN pg_class c ON c.oid = t.typrelid
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE t.typtype = 'c'
        AND c.relkind = 'c'
        AND n.nspname NOT IN ${SYSTEM_SCHEMAS}
      ORDER BY t.typname, a.attnum;
    `;
  const res = await adapter.query(sql, [], database);
  const compMap = new Map<
    string,
    PostgresCustomType & { compositeFields: { name: string; type: string }[] }
  >();
  for (const row of res.rows) {
    const key = `${row.schema_name}.${row.type_name}`;
    let entry = compMap.get(key);
    if (!entry) {
      entry = {
        name: row.type_name as string,
        schema: row.schema_name as string,
        kind: 'composite',
        compositeFields: []
      };
      compMap.set(key, entry);
    }
    entry.compositeFields.push({ name: row.field_name as string, type: row.field_type as string });
  }
  return [...compMap.values()];
}

async function loadDomains(
  adapter: DatabaseAdapter,
  database: string
): Promise<PostgresCustomType[]> {
  const sql = `
      SELECT
        t.typname   AS type_name,
        n.nspname   AS schema_name,
        pg_catalog.format_type(t.typbasetype, t.typtypmod) AS base_type,
        t.typnotnull AS not_null,
        t.typdefault AS default_value,
        pg_catalog.pg_get_constraintdef(con.oid) AS check_clause
      FROM pg_type t
      JOIN pg_namespace n ON n.oid = t.typnamespace
      LEFT JOIN pg_constraint con ON con.contypid = t.oid
      WHERE t.typtype = 'd'
        AND n.nspname NOT IN ${SYSTEM_SCHEMAS}
      ORDER BY t.typname;
    `;
  const res = await adapter.query(sql, [], database);
  return res.rows.map(row => ({
    name: row.type_name as string,
    schema: row.schema_name as string,
    kind: 'domain' as const,
    domainBase: row.base_type as string,
    domainNotNull: row.not_null as boolean,
    domainDefault: row.default_value as string | null,
    domainCheck: row.check_clause as string | null
  }));
}

/** Enums, then composites, then domains. A kind whose catalog read fails is logged and left out. */
export async function getPostgresCustomTypes(
  adapter: DatabaseAdapter,
  database: string
): Promise<PostgresCustomType[]> {
  const results: PostgresCustomType[] = [];
  const kinds: [string, typeof loadEnums][] = [
    ['enums', loadEnums],
    ['composite types', loadComposites],
    ['domains', loadDomains]
  ];
  for (const [label, load] of kinds) {
    try {
      results.push(...(await load(adapter, database)));
    } catch (err) {
      log.error(`Failed to fetch PostgreSQL ${label}: ${errorMessage(err)}`);
    }
  }
  return results;
}

export function buildCreateTypeDDL(t: PostgresCustomType): string {
  const qname = `${quoteDouble(t.schema)}.${quoteDouble(t.name)}`;

  if (t.kind === 'enum') {
    const vals = (t.enumValues || []).map(v => `'${v.replace(/'/g, "''")}'`).join(', ');
    return `CREATE TYPE ${qname} AS ENUM (${vals});`;
  }

  if (t.kind === 'composite') {
    const fields = (t.compositeFields || [])
      .map(f => `  ${quoteDouble(f.name)} ${f.type}`)
      .join(',\n');
    return `CREATE TYPE ${qname} AS (\n${fields}\n);`;
  }

  let ddl = `CREATE DOMAIN ${qname} AS ${t.domainBase}`;
  if (t.domainDefault !== null && t.domainDefault !== undefined)
    ddl += ` DEFAULT ${t.domainDefault}`;
  if (t.domainNotNull) ddl += ' NOT NULL';
  if (t.domainCheck) ddl += ` ${t.domainCheck}`;
  return ddl + ';';
}

export function buildDropTypeDDL(t: PostgresCustomType): string {
  return `DROP ${t.kind === 'domain' ? 'DOMAIN' : 'TYPE'} IF EXISTS ${quoteDouble(t.schema)}.${quoteDouble(t.name)} CASCADE;`;
}
