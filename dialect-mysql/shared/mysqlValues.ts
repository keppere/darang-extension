// MySQL's value rules: the SQL value strategy, and the key placeholders the pack's export and backup bind for key cursors.

import {
  GENERIC_SQL_VALUE_STRATEGY,
  RAW_SQL_MARKER,
  type SqlValueStrategy
} from '@host/shared/dialects/sqlValue';

const MYSQL_SPATIAL_TYPE =
  /^(geometry|point|linestring|polygon|multipoint|multilinestring|multipolygon|geomcollection|geometrycollection)\b/i;
const MYSQL_BIT_TYPE = /^bit\b/i;
const MYSQL_INTEGER_TYPE = /^(tinyint|smallint|mediumint|int|integer|bigint)\b/i;
const MAX_SAFE_INTEGER_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const MAX_UINT64 = (1n << 64n) - 1n;

/**
 * SQL text for a MySQL value that neither a bound parameter nor a quoted literal carries faithfully, or null:
 *  - the SELECT-generated geometry expression of a spatial column. The marker is in-band, so it is honoured ONLY
 *    for a spatial column type: a text column that happens to start with the marker string is user data and must
 *    stay a bound value (otherwise a row in the source database could inject SQL into the target);
 *  - negative zero (`String(-0)` and the driver's escaping both give `0`): `-0e0`;
 *  - a BIT value above 2^53, which `CAST(col AS UNSIGNED)` hands over as decimal digits. Quoted, MySQL reads the
 *    digits as a byte string and saturates the BIT column to all ones. Only a value above 2^53 qualifies:
 *    smaller ones arrive as JS numbers, and a short digit string is some other dialect's bit string.
 */
function mysqlInlineSql(val: unknown, columnType?: string): string | null {
  if (
    typeof val === 'string' &&
    val.startsWith(RAW_SQL_MARKER) &&
    !!columnType &&
    MYSQL_SPATIAL_TYPE.test(columnType.trim())
  ) {
    return val.slice(RAW_SQL_MARKER.length);
  }
  if (typeof val === 'number') return Object.is(val, -0) ? '-0e0' : null;
  if (
    typeof val === 'string' &&
    columnType &&
    MYSQL_BIT_TYPE.test(columnType.trim()) &&
    /^\d{16,20}$/.test(val)
  ) {
    const n = BigInt(val);
    if (n > MAX_SAFE_INTEGER_BIG && n <= MAX_UINT64) return val;
  }
  return null;
}

/**
 * The placeholder a MySQL key value is bound through. A BIGINT cursor travels as a decimal string (a JS number
 * rounds above 2^53) and a TIMESTAMP as `UNIX_TIMESTAMP` text, so each is cast back to the column's own type.
 */
export function mysqlKeyPlaceholder(type?: string): string {
  if (!type) return '?';
  const lower = type.trim().toLowerCase();
  if (lower.includes('unsigned') && lower.includes('bigint')) {
    return 'CAST(? AS UNSIGNED)';
  }
  if (lower.includes('bigint')) {
    return 'CAST(? AS SIGNED)';
  }
  if (/^timestamp\b/i.test(lower)) {
    return 'FROM_UNIXTIME(CAST(? AS DECIMAL(20,6)))';
  }
  if (/^datetime\b/i.test(lower)) {
    return 'CAST(? AS DATETIME(6))';
  }
  if (/^date\b/i.test(lower)) {
    return 'CAST(? AS DATE)';
  }
  if (/^time\b/i.test(lower)) {
    return 'CAST(? AS TIME(6))';
  }
  return '?';
}

export const mysqlValueStrategy: SqlValueStrategy = {
  ...GENERIC_SQL_VALUE_STRATEGY,
  inlineSql: mysqlInlineSql,
  verbatimLiteral(val, columnType) {
    const inline = mysqlInlineSql(val, columnType);
    if (inline !== null) return inline;
    // Integer column values read as string text (to protect BIGINT fidelity) are emitted as bare digits.
    if (
      typeof val === 'string' &&
      columnType &&
      MYSQL_INTEGER_TYPE.test(columnType.trim()) &&
      /^-?\d+$/.test(val)
    ) {
      return val;
    }
    return null;
  },
  keyPlaceholder: mysqlKeyPlaceholder,
  qualifiesKeyColumns: true
};
