// SQL Server's value rules: the SQL value strategy (dates in ISO 8601 with a T, binary and CLR values as `0x…`,
// sql_variant typed literals written as they are).

import {
  GENERIC_SQL_VALUE_STRATEGY,
  RAW_SQL_MARKER,
  type SqlValueStrategy
} from '@host/shared/dialects/sqlValue';

/**
 * Serializes a JS `Date` to an ISO 8601 string `'YYYY-MM-DDTHH:MM:SS[.mmm]'` with `T` separator.
 * In SQL Server, the ISO 8601 `T` format is strictly language- and DATEFORMAT-independent.
 *
 * Note: JS `Date` has millisecond precision (up to 3 fractional digits). SQL Server's `datetime2(7)`
 * supports 7 digits (100ns precision), but when Tedious maps temporal values to JS Date objects,
 * sub-millisecond precision is lost.
 */
export function formatDateForMssql(val: Date, columnType?: string): string {
  // The mssql adapter connects with tedious `useUTC: true`, so a column's wall-clock value is
  // carried in the Date's UTC fields. Local getters would shift every dumped value by the machine's
  // timezone offset.
  const p = (n: number, width = 2) => String(n).padStart(width, '0');
  const base =
    `${p(val.getUTCFullYear(), 4)}-${p(val.getUTCMonth() + 1)}-${p(val.getUTCDate())}T` +
    `${p(val.getUTCHours())}:${p(val.getUTCMinutes())}:${p(val.getUTCSeconds())}`;
  const ms = val.getUTCMilliseconds();
  if (columnType && /^time\b/i.test(columnType.trim())) {
    // A TIME column rejects a date part and the `T` separator (Msg 241); tedious carries it as a Date.
    const t = `${p(val.getUTCHours())}:${p(val.getUTCMinutes())}:${p(val.getUTCSeconds())}`;
    return ms > 0 ? `${t}.${p(ms, 3)}` : t;
  }
  return ms > 0 ? `${base}.${p(ms, 3)}` : base;
}

const BINARY_TEXT_COLUMN =
  /^(var)?binary|^image|^timestamp|^rowversion|^geography|^geometry|^hierarchyid/i;

export const mssqlValueStrategy: SqlValueStrategy = {
  ...GENERIC_SQL_VALUE_STRATEGY,
  verbatimLiteral(val, columnType) {
    if (typeof val !== 'string') return null;
    // The mssql adapter hands binary and CLR values (geography, hierarchyid…) over as `0x…` strings;
    // quoting them as N'0x…' would be an nvarchar that SQL Server refuses to convert.
    if (/^0x[0-9a-f]*$/i.test(val) && columnType && BINARY_TEXT_COLUMN.test(columnType.trim())) {
      return val;
    }
    // A sql_variant read as a typed literal (see mssqlVariant.ts) is already SQL: write it as it is.
    // Only a sql_variant column can carry it: any other string column holds user text that could begin with the marker.
    if (val.startsWith(RAW_SQL_MARKER) && /^sql_variant\b/i.test((columnType ?? '').trim())) {
      return val.slice(RAW_SQL_MARKER.length);
    }
    return null;
  },
  dateLiteral: (val, columnType) => `'${formatDateForMssql(val, columnType)}'`
};
