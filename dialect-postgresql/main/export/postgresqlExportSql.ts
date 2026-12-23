import { fkKey, topoSortTables } from '@host/main/dialects';

export function mapPostgresToMysqlType(pgType: string): string {
  const lower = pgType.toLowerCase();
  if (lower.startsWith('uuid')) return 'char(36)';
  if (lower.startsWith('character varying') || lower.startsWith('varchar')) {
    return lower.replace('character varying', 'varchar');
  }
  if (lower.startsWith('timestamp') || lower.startsWith('timestamptz')) {
    return 'datetime';
  }
  if (lower.startsWith('boolean') || lower === 'bool') {
    return 'tinyint(1)';
  }
  if (lower.startsWith('bytea')) {
    return 'longblob';
  }
  if (lower.startsWith('jsonb') || lower.startsWith('json')) {
    return 'json';
  }
  if (lower.startsWith('double precision')) {
    return 'double';
  }
  if (lower.startsWith('real')) {
    return 'float';
  }
  if (lower.startsWith('serial')) return 'int';
  if (lower.startsWith('bigserial')) return 'bigint';
  if (lower.startsWith('smallserial')) return 'smallint';
  return pgType;
}

export function mapPostgresToMysqlDefault(defVal: string, _colType: string): string {
  let val = defVal.trim();
  val = val.replace(/::[\w\s"().]+$/, '');
  if (val.toLowerCase().startsWith('nextval(')) {
    return 'NULL';
  }
  return val;
}

/**
 * DDL that creates a materialized view `WITH NO DATA`,
 * followed by any index creation statements.
 */
export function buildPostgresMaterializedViewDDL(
  schema: string,
  name: string,
  body: string,
  indexDefs?: string[]
): string {
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const cleanBody = body.replace(/[\s;]+$/, '');
  let ddl = `CREATE MATERIALIZED VIEW ${q(schema)}.${q(name)} AS\n${cleanBody}\nWITH NO DATA;`;

  if (indexDefs && indexDefs.length > 0) {
    for (const idx of indexDefs) {
      const cleanIdx = idx.trim().replace(/;+\s*$/, '');
      if (cleanIdx) {
        ddl += `\n${cleanIdx};`;
      }
    }
  }
  return ddl;
}

/**
 * `REFRESH MATERIALIZED VIEW` for a view the dump created `WITH NO DATA`.
 */
export function buildPostgresRefreshMaterializedView(schema: string, name: string): string {
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  return `REFRESH MATERIALIZED VIEW ${q(schema)}.${q(name)};`;
}

export interface PostgresViewDependencyInfo {
  referencingSchema: string;
  referencingName: string;
  referencedSchema: string;
  referencedName: string;
}

/**
 * Topologically sorts plain views and materialized views together so that
 * referenced views/materialized views are created before the views that depend on them.
 */
export function sortPostgresViewsByDependency<T extends { schema: string; name: string }>(
  views: T[],
  dependencies: PostgresViewDependencyInfo[]
): T[] {
  if (views.length <= 1) return views;

  const viewKeys = new Set(views.map(v => fkKey(v.schema, v.name)));
  const deps = new Map<string, Set<string>>();

  for (const v of views) {
    deps.set(fkKey(v.schema, v.name), new Set());
  }

  for (const d of dependencies) {
    const fromKey = fkKey(d.referencingSchema, d.referencingName);
    const toKey = fkKey(d.referencedSchema, d.referencedName);
    if (viewKeys.has(fromKey) && viewKeys.has(toKey)) {
      deps.get(fromKey)?.add(toKey);
    }
  }

  return topoSortTables(views, deps);
}
