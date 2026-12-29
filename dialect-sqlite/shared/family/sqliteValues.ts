import { GENERIC_SQL_VALUE_STRATEGY, type SqlValueStrategy } from '@host/shared/dialects';

/**
 * A REAL that has to stay one: SQLite tells 5.0 from 5 in a column without a type, and a JS number does not. A boxed number
 * passes between processes as it is.
 */
export const asReal = (value: number): unknown => Object(value);

/** The literal of a value that the common rules would write as another one. */
export function sqliteLiteral(value: unknown): string | null {
  if (typeof value === 'bigint') return String(value);
  const isBoxed = value instanceof Number;
  if (!isBoxed && typeof value !== 'number') return null;
  const number = Number(value);
  // SQLite has no word for infinity; a literal past the largest REAL is read as it.
  if (number === Infinity) return '9e999';
  if (number === -Infinity) return '-9e999';
  if (!isBoxed) return null;
  const text = String(number);
  return /[.e]/.test(text) ? text : `${text}.0`;
}

export const sqliteFamilySqlValue: SqlValueStrategy = {
  ...GENERIC_SQL_VALUE_STRATEGY,
  inlineSql: sqliteLiteral,
  verbatimLiteral: sqliteLiteral
};
