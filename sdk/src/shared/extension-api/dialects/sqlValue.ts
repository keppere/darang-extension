/**
 * Serializes a JS `Date` to a `YYYY-MM-DD HH:MM:SS[.mmm]` literal using **local** wall-clock
 * components — matching how the `pg` / `mysql2` drivers re-parse a `timestamp`/`datetime`
 * column on read. The previous `toISOString().slice(0, 19)` silently shifted every value to
 * UTC and dropped sub-second precision.
 */
export function formatDateForSql(val: Date): string {
  const p = (n: number, width = 2) => String(n).padStart(width, '0');
  const base =
    `${val.getFullYear()}-${p(val.getMonth() + 1)}-${p(val.getDate())} ` +
    `${p(val.getHours())}:${p(val.getMinutes())}:${p(val.getSeconds())}`;
  const ms = val.getMilliseconds();
  return ms > 0 ? `${base}.${p(ms, 3)}` : base;
}

/**
 * How a dialect's SQL text carries values and keyset cursors. The behaviour that differs per engine
 * and does not fit a flag: what a value is written as before the generic quoting rules apply, and how
 * a key value is bound.
 */
export interface SqlValueStrategy {
  /** SQL that replaces a `?` placeholder for a value that cannot travel as a bound parameter, or null to bind it. */
  inlineSql(val: unknown, columnType?: string): string | null;
  /** Text written as it is, before any quoting: a value that is already SQL or must stay bare. Null when
   *  the generic rules apply. Includes `inlineSql`. */
  verbatimLiteral(val: unknown, columnType?: string): string | null;
  /** A date or timestamp value as a quoted literal. */
  dateLiteral(val: Date, columnType?: string): string;
  /** Whether a column of this declared type holds an array written in the dialect's array text form. */
  isArrayColumnType(columnType: string): boolean;
  /** The placeholder a key value is bound through, or null for the dialect's plain bind placeholder. */
  keyPlaceholder(columnType?: string): string | null;
  /** Whether keyset queries qualify key columns with the table name (`` `t`.`id` ``). */
  qualifiesKeyColumns: boolean;
}

const noInlineSql = (): null => null;
const plainDate = (val: Date): string => `'${formatDateForSql(val)}'`;
const notArray = (): boolean => false;
const plainKeyPlaceholder = (): null => null;

export const GENERIC_SQL_VALUE_STRATEGY: SqlValueStrategy = {
  inlineSql: noInlineSql,
  verbatimLiteral: noInlineSql,
  dateLiteral: plainDate,
  isArrayColumnType: notArray,
  keyPlaceholder: plainKeyPlaceholder,
  qualifiesKeyColumns: false
};

/** Marks a text value that is already a complete SQL expression, written verbatim by the INSERT writer. */
export const RAW_SQL_MARKER = '\u0001RAW\u0001';
