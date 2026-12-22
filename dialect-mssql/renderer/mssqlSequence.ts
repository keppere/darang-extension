// ──────────────────────────────────────────────
// mssqlSequence.ts — the T-SQL the Sequence Editor runs for SQL Server. The editor was written for
// engines with OWNED BY, RENAME TO and nextval; SQL Server has sys.sequences, ALTER SCHEMA …
// TRANSFER, sp_rename and NEXT VALUE FOR, and no sequence ownership.
// ──────────────────────────────────────────────

import type {
  QualifiedSequenceFields,
  SequenceFields,
  SequenceStatements
} from '@host/renderer/dialects';

const q = (n: string) => `[${n.replace(/]/g, ']]')}]`;
const lit = (s: string) => `N'${s.replace(/'/g, "''")}'`;
const qualified = (schema: string, name: string) => `${q(schema)}.${q(name)}`;

/** Catalog read for one sequence. Bound as (@__p1 = schema, @__p2 = name); numbers come back as text so a bigint is exact. */
const MSSQL_SEQUENCE_DETAILS_SQL = `SELECT
    TYPE_NAME(s.system_type_id) AS data_type,
    CAST(s.start_value AS NVARCHAR(40)) AS start_value,
    CAST(s.minimum_value AS NVARCHAR(40)) AS min_value,
    CAST(s.maximum_value AS NVARCHAR(40)) AS max_value,
    CAST(s.increment AS NVARCHAR(40)) AS increment_by,
    s.is_cycling AS cycle,
    s.cache_size AS cache_size,
    CAST(s.current_value AS NVARCHAR(40)) AS last_value
  FROM sys.sequences s
  JOIN sys.schemas sc ON sc.schema_id = s.schema_id
  WHERE sc.name = @__p1 AND s.name = @__p2;`;

function cacheClause(cacheSize: string): string {
  const n = cacheSize.trim();
  return n === '' || n === '0' ? 'NO CACHE' : `CACHE ${n}`;
}

export function buildMssqlSequenceCreate(
  schema: string,
  name: string,
  f: SequenceFields,
  dataType = 'bigint'
): string {
  const parts = [`AS ${dataType}`];
  // Left out, START WITH is the type's minimum (-9223372036854775808 for bigint), not 1.
  if (f.minVal) parts.push(`START WITH ${f.minVal}`);
  else if (!f.incrementBy.trim().startsWith('-')) parts.push('START WITH 1');
  parts.push(`INCREMENT BY ${f.incrementBy || '1'}`);
  parts.push(f.minVal ? `MINVALUE ${f.minVal}` : 'NO MINVALUE');
  parts.push(f.maxVal ? `MAXVALUE ${f.maxVal}` : 'NO MAXVALUE');
  parts.push(f.cycle ? 'CYCLE' : 'NO CYCLE');
  parts.push(cacheClause(f.cacheSize));
  return `CREATE SEQUENCE ${qualified(schema, name || 'sequence_name')} ${parts.join(' ')};`;
}

/** The statements that turn the loaded sequence into the edited one, one per line, in the order they must run. */
export function buildMssqlSequenceAlter(
  old: QualifiedSequenceFields,
  next: QualifiedSequenceFields
): string[] {
  const sqls: string[] = [];
  let schema = old.schema;
  let name = old.name;

  if (next.name !== old.name) {
    sqls.push(`EXEC sp_rename ${lit(qualified(schema, name))}, ${lit(next.name)};`);
    name = next.name;
  }
  if (next.schema !== old.schema) {
    sqls.push(`ALTER SCHEMA ${q(next.schema)} TRANSFER ${qualified(schema, name)};`);
    schema = next.schema;
  }

  const parts: string[] = [];
  if (next.incrementBy !== old.incrementBy) parts.push(`INCREMENT BY ${next.incrementBy || '1'}`);
  if (next.minVal !== old.minVal)
    parts.push(next.minVal ? `MINVALUE ${next.minVal}` : 'NO MINVALUE');
  if (next.maxVal !== old.maxVal)
    parts.push(next.maxVal ? `MAXVALUE ${next.maxVal}` : 'NO MAXVALUE');
  if (next.cycle !== old.cycle) parts.push(next.cycle ? 'CYCLE' : 'NO CYCLE');
  if (next.cacheSize !== old.cacheSize) parts.push(cacheClause(next.cacheSize));
  if (parts.length > 0) sqls.push(`ALTER SEQUENCE ${qualified(schema, name)} ${parts.join(' ')};`);
  return sqls;
}

export const mssqlSequenceAdvanceSql = (schema: string, name: string) =>
  `SELECT NEXT VALUE FOR ${qualified(schema, name)} AS val;`;

export const mssqlSequenceRestartSql = (schema: string, name: string) =>
  `ALTER SEQUENCE ${qualified(schema, name)} RESTART;`;

/** The next value handed out will be `value`. Text keeps a bigint past 2^53 exact; anything but an integer is refused. */
export const mssqlSequenceSetNextSql = (schema: string, name: string, value: number | string) => {
  const text = typeof value === 'number' ? String(Math.trunc(value)) : value.trim();
  if (!/^[+-]?\d+$/.test(text)) throw new Error('Please enter a valid whole number');
  return `ALTER SEQUENCE ${qualified(schema, name)} RESTART WITH ${text};`;
};

export const mssqlSequenceStatements: SequenceStatements = {
  detailsSql: MSSQL_SEQUENCE_DETAILS_SQL,
  create: buildMssqlSequenceCreate,
  alter: buildMssqlSequenceAlter,
  advance: mssqlSequenceAdvanceSql,
  restart: mssqlSequenceRestartSql,
  setNext: mssqlSequenceSetNextSql
};
