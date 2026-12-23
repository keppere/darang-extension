// PostgreSQL's SQL for the mirror's checksum diff (the counterpart of ../hashSql.ts and ../mysqlTableSql.ts). Both servers
// run the SAME statement over the same key range, and the engine compares what they send back. Everything here only
// builds text; nothing executes. Statements use numbered placeholders (`$1`) and cast each one to the column's own type, so
// a key that travelled as text compares exactly.
//
// Values travel as text in both directions (`col::text`, `$n::<type>`): the server's own input/output functions round-trip
// every type, which no driver does (bigint, timestamp microseconds, numeric, json spacing, arrays, extension types). That is
// only exact when both sessions print alike, which `PG_EXACT_TEXT_SETTINGS` (the adapter's session mixin) pins.

import type { Built, TableSql } from '@host/main/backup';
import type { KeyRange, KeyValues, MirrorColumn, TableRef } from '@host/main/backup';
import { pgInserts } from './pgInserts';
import { pgQualified } from './pgSql';

type Quote = (n: string) => string;

const tuple = (parts: string[]): string =>
  parts.length === 1 ? parts[0] : `(${parts.join(', ')})`;

/** Hands out `$1`, `$2`, ... and remembers the values in the same order. */
class Params {
  readonly values: unknown[] = [];
  next(value: unknown, type: string): string {
    this.values.push(value);
    return `$${this.values.length}::${type}`;
  }
}

/** `key > lo AND key <= hi` over a (possibly composite) key; row comparison is lexicographic in PostgreSQL. */
function rangePredicate(
  range: KeyRange,
  keyCols: string[],
  keyTypes: Record<string, string>,
  alias: string,
  q: Quote,
  params: Params
): string {
  const cols = tuple(keyCols.map(c => `${alias}.${q(c)}`));
  const placeholders = (values: KeyValues) =>
    tuple(keyCols.map((c, i) => params.next(values[i], keyTypes[c])));
  const parts: string[] = [];
  if (range.lo) parts.push(`${cols} > ${placeholders(range.lo)}`);
  if (range.hi) parts.push(`${cols} <= ${placeholders(range.hi)}`);
  return parts.length > 0 ? parts.join(' AND ') : 'true';
}

/**
 * One column as `<characters>:<text>`, or `N` for NULL, and the pieces of a row are joined with nothing between them: the
 * length says where each value ends, so NULL, the empty string and a value that holds any separator never produce the
 * same row text.
 */
export function rowTextExpression(columns: MirrorColumn[], alias: string, q: Quote): string {
  if (columns.length === 0) return `''::text`;
  return columns
    .map(c => {
      const text = `${alias}.${q(c.name)}::text`;
      return `COALESCE(length(${text})::text || ':' || ${text}, 'N')`;
    })
    .join(' || ');
}

/**
 * The two accumulators: sums of two disjoint 64-bit halves of one MD5. Sums are order independent (no ORDER BY, so a table
 * without a key is compared the same way) and exact in numeric; `bit_xor` would need PostgreSQL 14.
 */
const HASH_SELECT =
  `count(*)::text AS n, ` +
  `COALESCE(sum(('x' || substr(m, 1, 16))::bit(64)::bigint::numeric), 0)::text AS x, ` +
  `COALESCE(sum(('x' || substr(m, 17, 16))::bit(64)::bigint::numeric), 0)::text AS s`;

export function pgRangeHash(args: {
  table: TableRef;
  columns: MirrorColumn[];
  keyCols: string[];
  keyTypes: Record<string, string>;
  range: KeyRange;
  q: Quote;
}): Built {
  const { table, columns, keyCols, keyTypes, range, q } = args;
  const params = new Params();
  const where =
    keyCols.length > 0 ? rangePredicate(range, keyCols, keyTypes, 't', q, params) : 'true';
  // OFFSET 0 keeps the planner from inlining the subquery, which would compute the row text once per accumulator.
  return {
    sql:
      `SELECT ${HASH_SELECT} FROM (SELECT md5(${rowTextExpression(columns, 't', q)}) AS m ` +
      `FROM ${pgQualified(table, q)} AS t WHERE ${where} OFFSET 0) d`,
    params: params.values
  };
}

const keySelectList = (keyColumns: MirrorColumn[], alias: string, q: Quote): string =>
  keyColumns.map(c => `${alias}.${q(c.name)}::text AS ${q(c.name)}`).join(', ');

export function pgBoundary(args: {
  table: TableRef;
  keyColumns: MirrorColumn[];
  keyTypes: Record<string, string>;
  range: KeyRange;
  offset: number;
  q: Quote;
}): Built {
  const { table, keyColumns, keyTypes, range, offset, q } = args;
  const keyCols = keyColumns.map(c => c.name);
  const params = new Params();
  const where = rangePredicate(range, keyCols, keyTypes, 't', q, params);
  return {
    sql:
      `SELECT ${keySelectList(keyColumns, 't', q)} FROM ${pgQualified(table, q)} AS t WHERE ${where} ` +
      `ORDER BY ${keyCols.map(c => `t.${q(c)}`).join(', ')} LIMIT 1 OFFSET ${Math.max(0, Math.floor(offset))}`,
    params: params.values
  };
}

export function pgBoundaries(args: {
  table: TableRef;
  keyColumns: MirrorColumn[];
  keyTypes: Record<string, string>;
  range: KeyRange;
  step: number;
  q: Quote;
}): Built {
  const { table, keyColumns, keyTypes, range, step, q } = args;
  const keyCols = keyColumns.map(c => c.name);
  const params = new Params();
  const where = rangePredicate(range, keyCols, keyTypes, 't', q, params);
  const order = keyCols.map(c => `t.${q(c)}`).join(', ');
  const names = keyCols.map(c => `x.${q(c)}`).join(', ');
  return {
    sql:
      `SELECT ${names} FROM (SELECT ${keySelectList(keyColumns, 't', q)}, ` +
      `row_number() OVER (ORDER BY ${order}) AS rn FROM ${pgQualified(table, q)} AS t WHERE ${where}) x ` +
      `WHERE x.rn % ${Math.max(1, Math.floor(step))} = 0 ORDER BY x.rn`,
    params: params.values
  };
}

export function pgBucketHash(args: {
  table: TableRef;
  columns: MirrorColumn[];
  keyColumns: MirrorColumn[];
  keyTypes: Record<string, string>;
  range: KeyRange;
  boundaries: KeyValues[];
  q: Quote;
}): Built {
  const { table, columns, keyColumns, keyTypes, range, boundaries, q } = args;
  const keyCols = keyColumns.map(c => c.name);
  const params = new Params();
  const cols = tuple(keyCols.map(c => `t.${q(c)}`));
  const whens = boundaries
    .map(
      (b, i) =>
        `WHEN ${cols} <= ${tuple(keyCols.map((c, k) => params.next(b[k], keyTypes[c])))} THEN ${i}`
    )
    .join(' ');
  const where = rangePredicate(range, keyCols, keyTypes, 't', q, params);
  return {
    sql:
      `SELECT bucket::text AS bucket, ${HASH_SELECT} FROM (SELECT CASE ${whens} ELSE ${boundaries.length} END AS bucket, ` +
      `md5(${rowTextExpression(columns, 't', q)}) AS m FROM ${pgQualified(table, q)} AS t WHERE ${where} OFFSET 0) d ` +
      `GROUP BY bucket ORDER BY bucket`,
    params: params.values
  };
}

const rowSelectList = (columns: MirrorColumn[], q: Quote): string =>
  columns.map(c => `t.${q(c.name)}::text AS ${q(c.name)}`).join(', ');

export function pgRangeRows(args: {
  table: TableRef;
  columns: MirrorColumn[];
  keyCols: string[];
  keyTypes: Record<string, string>;
  range: KeyRange;
  q: Quote;
}): Built {
  const { table, columns, keyCols, keyTypes, range, q } = args;
  const params = new Params();
  const where =
    keyCols.length > 0 ? rangePredicate(range, keyCols, keyTypes, 't', q, params) : 'true';
  // `t.col`, never the bare name: a bare ORDER BY name means the output column, which here is the text.
  const order = keyCols.length > 0 ? ` ORDER BY ${keyCols.map(c => `t.${q(c)}`).join(', ')}` : '';
  return {
    sql: `SELECT ${rowSelectList(columns, q)} FROM ${pgQualified(table, q)} AS t WHERE ${where}${order}`,
    params: params.values
  };
}

export function pgRangeDelete(args: {
  table: TableRef;
  keyCols: string[];
  keyTypes: Record<string, string>;
  range: KeyRange;
  q: Quote;
}): Built {
  const { table, keyCols, keyTypes, range, q } = args;
  const params = new Params();
  const where =
    keyCols.length > 0 ? rangePredicate(range, keyCols, keyTypes, 't', q, params) : 'true';
  return {
    sql: `DELETE FROM ${pgQualified(table, q)} AS t WHERE ${where}`,
    params: params.values
  };
}

export const pgTableSql: TableSql = {
  rangeHash: pgRangeHash,
  boundary: pgBoundary,
  boundaries: pgBoundaries,
  bucketHash: pgBucketHash,
  rangeRows: pgRangeRows,
  rangeDelete: pgRangeDelete,
  unkeyedPage(args): Built {
    // `ctid` is stable inside one snapshot, so successive pages neither repeat nor skip a row.
    return {
      sql:
        `SELECT ${rowSelectList(args.columns, args.q)} FROM ${pgQualified(args.table, args.q)} AS t ` +
        `ORDER BY t.ctid LIMIT ${args.limit} OFFSET ${args.offset}`,
      params: []
    };
  },
  async clearTable(session, table, q) {
    // TRUNCATE is refused when a foreign key points at the table, triggers off or not; DELETE has no such rule.
    await session.query(`DELETE FROM ${pgQualified(table, q)}`);
  },
  normaliseRows() {
    // Rows are read as the server's own text: nothing to adjust.
  },
  inserts: pgInserts
};
