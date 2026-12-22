// MySQL SQL builders for the mirror's checksum diff. Both servers run the SAME statement over the same key range
// and the engine compares the three numbers they send back. Everything here only builds text; nothing executes.

import type { KeyRange, KeyValues, MirrorColumn, TableRef } from '@host/main/backup';
import { buildMysqlExportSelectList } from '../export/exportSelectList';
import { mysqlKeyPlaceholder } from '@ext/dialect-mysql/shared/mysqlValues';

/** The columns that can be written and read back: a generated column is derived, so it is neither copied nor hashed. */
export function isGeneratedExtra(extra: string | null | undefined): boolean {
  return /\b(virtual|stored) generated\b/i.test(extra ?? '');
}

type HashKind = 'string' | 'binary' | 'spatial' | 'timestamp' | 'float' | 'cast';

function hashKind(type: string): HashKind {
  const t = type.trim().toLowerCase();
  if (/^timestamp\b/.test(t)) return 'timestamp';
  if (/^float\b/.test(t)) return 'float';
  if (/^(char|varchar|tinytext|text|mediumtext|longtext)\b/.test(t)) return 'string';
  if (/^(binary|varbinary|tinyblob|blob|mediumblob|longblob|bit)\b/.test(t)) return 'binary';
  if (
    /^(geometry|point|linestring|polygon|multipoint|multilinestring|multipolygon|geometrycollection|geomcollection)\b/.test(
      t
    )
  ) {
    return 'spatial';
  }
  return 'cast';
}

/**
 * One column as text, in utf8mb4 whatever the connection's character set is.
 *
 * Every piece is converted to the SAME character set and collation because `CONCAT` raises "illegal mix of
 * collations" when two implicit-collation columns disagree, and because a utf8mb3 connection would otherwise
 * turn a 4-byte character into `?` before it was hashed.
 */
function columnText(column: MirrorColumn, q: (n: string) => string): string {
  const c = q(column.name);
  switch (hashKind(column.type)) {
    case 'string':
      return `CONVERT(${c} USING utf8mb4)`;
    case 'binary':
      return `CONVERT(HEX(${c}) USING utf8mb4)`;
    case 'spatial':
      return `CONVERT(CONCAT(HEX(ST_AsBinary(${c})), ':', ST_SRID(${c})) USING utf8mb4)`;
    case 'timestamp':
      // The epoch is the same in every session time zone; the wall-clock text would not be.
      return `CAST(UNIX_TIMESTAMP(${c}) AS CHAR CHARACTER SET utf8mb4)`;
    case 'float':
      // A FLOAT prints with 6 digits, so two neighbouring values (1/7 and the float next to it) print alike. Widened to
      // a DOUBLE it prints exactly, and the same text parses back to the same FLOAT.
      return `CAST(${c} + 0e0 AS CHAR CHARACTER SET utf8mb4)`;
    default:
      return `CAST(${c} AS CHAR CHARACTER SET utf8mb4)`;
  }
}

/**
 * A value as `<characters>:<text>`, or `N` for NULL, and the pieces of a row are joined with nothing between them. The
 * length says where each value ends, so NULL, the empty string, a value that looks like another column's, and one that
 * holds any separator at all can never produce the same row text. (An escaping scheme that REPLACEd the separators
 * gave the same guarantee at twice the cost, measured on a 1.5 M row table.)
 */
function piece(column: MirrorColumn, q: (n: string) => string): string {
  const c = q(column.name);
  const text = columnText(column, q);
  // The length is read from the cheapest expression that has it, so a large value is not converted twice.
  switch (hashKind(column.type)) {
    case 'string':
      return `COALESCE(CONCAT(CHAR_LENGTH(${c}), ':', ${text}), 'N')`;
    case 'binary':
      return `COALESCE(CONCAT(LENGTH(${c}) * 2, ':', ${text}), 'N')`;
    default:
      return `COALESCE(CONCAT(CHAR_LENGTH(${text}), ':', ${text}), 'N')`;
  }
}

/** The text one row is hashed from. */
export function rowTextExpression(columns: MirrorColumn[], q: (n: string) => string): string {
  if (columns.length === 0) return `''`;
  return `CONCAT(${columns.map(c => piece(c, q)).join(', ')})`;
}

export function qualifiedTable(ref: TableRef, q: (n: string) => string): string {
  return `${q(ref.database)}.${q(ref.table)}`;
}

function tuple(parts: string[]): string {
  return parts.length === 1 ? parts[0] : `(${parts.join(', ')})`;
}

/**
 * `key > lo AND key <= hi` for a (possibly composite) key, with one placeholder per key column and the matching
 * `params`. A BIGINT or TIMESTAMP bound is cast back to the column's type, as the exporter's keyset paging does.
 */
export function rangePredicate(
  range: KeyRange,
  keyCols: string[],
  keyTypes: Record<string, string>,
  q: (n: string) => string
): { sql: string; params: unknown[] } {
  const cols = tuple(keyCols.map(c => q(c)));
  const placeholders = tuple(keyCols.map(c => mysqlKeyPlaceholder(keyTypes[c])));
  const parts: string[] = [];
  const params: unknown[] = [];
  if (range.lo) {
    parts.push(`${cols} > ${placeholders}`);
    params.push(...range.lo);
  }
  if (range.hi) {
    parts.push(`${cols} <= ${placeholders}`);
    params.push(...range.hi);
  }
  return { sql: parts.length > 0 ? parts.join(' AND ') : '1 = 1', params };
}

/**
 * Count and two order-independent accumulators over the rows of a range. Two independent accumulators (a 64-bit
 * XOR of MD5 prefixes and a decimal sum of CRC32) make a change that leaves both unmoved very unlikely, and being
 * order-independent they need no `ORDER BY`, so a table without a key is compared the same way.
 */
export function buildRangeHashSql(args: {
  table: TableRef;
  columns: MirrorColumn[];
  keyCols: string[];
  keyTypes: Record<string, string>;
  range: KeyRange;
  q: (n: string) => string;
}): { sql: string; params: unknown[] } {
  const { table, columns, keyCols, keyTypes, range, q } = args;
  const where =
    keyCols.length > 0
      ? rangePredicate(range, keyCols, keyTypes, q)
      : { sql: '1 = 1', params: [] as unknown[] };
  // NO_MERGE keeps the row text computed once per row instead of once per accumulator.
  const sql =
    `SELECT /*+ NO_MERGE(d) */ COUNT(*) AS n, ` +
    `CAST(COALESCE(BIT_XOR(CAST(CONV(SUBSTRING(MD5(t), 1, 16), 16, 10) AS UNSIGNED)), 0) AS CHAR) AS x, ` +
    `CAST(COALESCE(SUM(CRC32(t)), 0) AS CHAR) AS s ` +
    `FROM (SELECT ${rowTextExpression(columns, q)} AS t FROM ${qualifiedTable(table, q)} WHERE ${where.sql}) AS d`;
  return { sql, params: where.params };
}

const isBitType = (type: string) => /^bit\b/i.test(type.trim());
const isFloatType = (type: string) => /^float\b/i.test(type.trim());
const isLongText = (type: string) => /^(tinytext|text|mediumtext|longtext)\b/i.test(type.trim());

/**
 * The select list a repaired range is read with: the exporter's exact-text rules, except BIT. The driver hands a BIT
 * column over as a number, which loses everything above 2^53 in a BIT(64); read as an unsigned integer, a large one
 * arrives as a decimal string and is written back as digits.
 */
export function rowSelectList(
  columns: MirrorColumn[],
  keyCols: string[],
  q: (n: string) => string
): string {
  return columns
    .map(c =>
      isBitType(c.type)
        ? `CAST(${q(c.name)} AS UNSIGNED) AS ${q(c.name)}`
        : isFloatType(c.type)
          ? `${q(c.name)} + 0e0 AS ${q(c.name)}`
          : isLongText(c.type)
            ? // MariaDB stores JSON as LONGTEXT but reports it to the driver as JSON, which parses it (and drops the
              // original spacing). Converted, it is an ordinary string.
              `CONVERT(${q(c.name)} USING utf8mb4) AS ${q(c.name)}`
            : buildMysqlExportSelectList([c], keyCols, q, 'connection')
    )
    .join(', ');
}

/** A value that has its own literal: a BIT as a plain integer, and a negative zero (which `String(-0)` loses). */
export function specialLiteral(type: string, value: unknown): string | null {
  if (
    typeof value === 'number' &&
    Object.is(value, -0) &&
    /^(float|double|real)\b/i.test(type.trim())
  ) {
    return '-0e0';
  }
  if (!isBitType(type) || value === null || value === undefined) return null;
  try {
    return BigInt(String(value)).toString();
  } catch {
    return null;
  }
}

/** The key columns of a table as the exporter reads them (BIGINT and TIMESTAMP as text), for building bounds. */
export function keySelectList(keyColumns: MirrorColumn[], q: (n: string) => string): string {
  return buildMysqlExportSelectList(keyColumns, [], q, 'connection');
}

/** The key tuple of the row `offset` rows after the range's start, or no row when the range is shorter. */
export function buildBoundarySql(args: {
  table: TableRef;
  keyColumns: MirrorColumn[];
  keyTypes: Record<string, string>;
  range: KeyRange;
  offset: number;
  q: (n: string) => string;
}): { sql: string; params: unknown[] } {
  const { table, keyColumns, keyTypes, range, offset, q } = args;
  const keyCols = keyColumns.map(c => c.name);
  const where = rangePredicate(range, keyCols, keyTypes, q);
  const order = keyCols.map(c => `${qualifiedTable(table, q)}.${q(c)}`).join(', ');
  return {
    sql:
      `SELECT ${keySelectList(keyColumns, q)} FROM ${qualifiedTable(table, q)} WHERE ${where.sql} ` +
      `ORDER BY ${order} LIMIT 1 OFFSET ${Math.max(0, Math.floor(offset))}`,
    params: where.params
  };
}

/** The rows of a range in key order, in the exporter's `connection` format (exact text for the types that need it). */
export function buildRangeRowsSql(args: {
  table: TableRef;
  columns: MirrorColumn[];
  keyCols: string[];
  keyTypes: Record<string, string>;
  range: KeyRange;
  q: (n: string) => string;
}): { sql: string; params: unknown[] } {
  const { table, columns, keyCols, keyTypes, range, q } = args;
  const where =
    keyCols.length > 0
      ? rangePredicate(range, keyCols, keyTypes, q)
      : { sql: '1 = 1', params: [] as unknown[] };
  const order =
    keyCols.length > 0
      ? ` ORDER BY ${keyCols.map(c => `${qualifiedTable(table, q)}.${q(c)}`).join(', ')}`
      : '';
  return {
    sql: `SELECT ${rowSelectList(columns, keyCols, q)} FROM ${qualifiedTable(table, q)} WHERE ${where.sql}${order}`,
    params: where.params
  };
}

export function buildRangeDeleteSql(args: {
  table: TableRef;
  keyCols: string[];
  keyTypes: Record<string, string>;
  range: KeyRange;
  q: (n: string) => string;
}): { sql: string; params: unknown[] } {
  const { table, keyCols, keyTypes, range, q } = args;
  const where =
    keyCols.length > 0
      ? rangePredicate(range, keyCols, keyTypes, q)
      : { sql: '1 = 1', params: [] as unknown[] };
  return {
    sql: `DELETE FROM ${qualifiedTable(table, q)} WHERE ${where.sql}`,
    params: where.params
  };
}

/**
 * The keys at positions `step`, `2 * step`, ... of a range, in one query (window functions: MySQL 8, MariaDB 10.2).
 * They cut the range into buckets of `step` rows each.
 */
export function buildBoundariesSql(args: {
  table: TableRef;
  keyColumns: MirrorColumn[];
  keyTypes: Record<string, string>;
  range: KeyRange;
  step: number;
  q: (n: string) => string;
}): { sql: string; params: unknown[] } {
  const { table, keyColumns, keyTypes, range, step, q } = args;
  const keyCols = keyColumns.map(c => c.name);
  const where = rangePredicate(range, keyCols, keyTypes, q);
  const t = qualifiedTable(table, q);
  const order = keyCols.map(c => `${t}.${q(c)}`).join(', ');
  const names = keyCols.map(c => `x.${q(c)}`).join(', ');
  return {
    sql:
      `SELECT ${names} FROM (SELECT ${keySelectList(keyColumns, q)}, ROW_NUMBER() OVER (ORDER BY ${order}) AS rn ` +
      `FROM ${t} WHERE ${where.sql}) AS x WHERE x.rn % ${Math.max(1, Math.floor(step))} = 0 ORDER BY x.rn`,
    params: where.params
  };
}

/**
 * Count and the two accumulators for each bucket of a range, in one query: `bucket` is the index of the first boundary
 * a row is at or below, and the last bucket holds everything after the last boundary. Run on both servers with the
 * source's boundaries, the buckets line up even when the destination has rows the source lacks.
 */
export function buildBucketHashSql(args: {
  table: TableRef;
  columns: MirrorColumn[];
  keyColumns: MirrorColumn[];
  keyTypes: Record<string, string>;
  range: KeyRange;
  boundaries: KeyValues[];
  q: (n: string) => string;
}): { sql: string; params: unknown[] } {
  const { table, columns, keyColumns, keyTypes, range, boundaries, q } = args;
  const keyCols = keyColumns.map(c => c.name);
  const cols = tuple(keyCols.map(c => q(c)));
  const placeholders = tuple(keyCols.map(c => mysqlKeyPlaceholder(keyTypes[c])));
  const whens = boundaries.map((_, i) => `WHEN ${cols} <= ${placeholders} THEN ${i}`).join(' ');
  const where = rangePredicate(range, keyCols, keyTypes, q);
  const params = [...boundaries.flat(), ...where.params];
  return {
    sql:
      `SELECT /*+ NO_MERGE(d) */ d.bucket AS bucket, COUNT(*) AS n, ` +
      `CAST(COALESCE(BIT_XOR(CAST(CONV(SUBSTRING(MD5(d.t), 1, 16), 16, 10) AS UNSIGNED)), 0) AS CHAR) AS x, ` +
      `CAST(COALESCE(SUM(CRC32(d.t)), 0) AS CHAR) AS s ` +
      `FROM (SELECT CASE ${whens} ELSE ${boundaries.length} END AS bucket, ${rowTextExpression(columns, q)} AS t ` +
      `FROM ${qualifiedTable(table, q)} WHERE ${where.sql}) AS d GROUP BY d.bucket ORDER BY d.bucket`,
    params
  };
}
