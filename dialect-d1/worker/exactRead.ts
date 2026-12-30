// D1 answers in JSON made from doubles: an integer past 2^53 is rounded, infinity is null, and a BLOB is a list of numbers.
// A result that may hold such a value is read a second time with one more column, which has the exact values as text.

import { tokenize } from '@host/shared/sql';
import { columnSources, type ColumnSource, type SelectShape } from './selectList';

/** The most columns D1 gives in one result. */
const MAX_RESULT_COLUMNS = 100;
const MAX_INTEGER = 2 ** 63;

const EXACT_COLUMN = '\u0001exact';

/** A number that can be a rounded integer. A larger one is a REAL, which JSON carries exactly. */
const mayBeRounded = (value: unknown): boolean =>
  typeof value === 'number' &&
  !Number.isSafeInteger(value) &&
  Number.isInteger(value) &&
  Math.abs(value) <= MAX_INTEGER;

/** The columns, by index, with a value that can be a rounded integer. */
export function roundedColumns(columns: readonly string[], rows: readonly unknown[][]): number[] {
  return columns.flatMap((_, i) => (rows.some(row => mayBeRounded(row[i])) ? [i] : []));
}

/** Reads the value again: an integer as its digits, infinity as a sign, and null for one that JSON carries as it is. */
const exactSql = (expression: string): string =>
  `CASE typeof(${expression}) WHEN 'integer' THEN CAST(${expression} AS TEXT) ` +
  `WHEN 'real' THEN CASE ${expression} WHEN 9e999 THEN '+' WHEN -9e999 THEN '-' END END`;

export interface ExactRead {
  sql: string;
  /** The columns, by index, whose exact values the last column has. */
  columns: number[];
}

/**
 * The same query with the exact values of the columns that need it, or undefined when none does or the text does not allow it.
 */
export function exactRead(
  sql: string,
  shape: SelectShape,
  columns: readonly string[],
  rows: readonly unknown[][]
): ExactRead | undefined {
  // One more column would make rows distinct that are the same.
  if (shape.isDistinct || columns.length >= MAX_RESULT_COLUMNS) return undefined;
  const sources: ColumnSource[] | undefined = columnSources(shape, columns);
  if (!sources) return undefined;
  const rounded = new Set(roundedColumns(columns, rows));
  const wanted = sources.flatMap(({ expression }, i) => {
    const hasNull = mayHoldInfinity(sql) && rows.some(row => row[i] === null);
    return expression !== undefined && (rounded.has(i) || hasNull) ? [{ i, expression }] : [];
  });
  if (wanted.length === 0) return undefined;
  const list = wanted.map(({ expression }) => exactSql(expression)).join(', ');
  return {
    sql: `${sql.slice(0, shape.listEnd)}, json_array(${list}) AS "${EXACT_COLUMN}"${sql.slice(shape.listEnd)}`,
    columns: wanted.map(({ i }) => i)
  };
}

/** The catalogue has no infinity, and much of it is null. */
const mayHoldInfinity = (sql: string): boolean =>
  !/\b(?:sqlite_|pragma_)/i.test(sql) && /^\s*(?:SELECT|WITH|VALUES)\b/i.test(stripComments(sql));

const stripComments = (sql: string): string =>
  tokenize(sql, 'd1')
    .map(t => (t.type === 'comment' ? ' ' : t.value))
    .join('');

/** The columns, by index and beside those read exactly, with a null that may be an infinity. */
export function nullColumns(
  sql: string,
  rows: readonly unknown[][],
  exact: readonly number[] = []
): number[] {
  if (!mayHoldInfinity(sql)) return [];
  return (rows[0] ?? []).flatMap((_, i) =>
    !exact.includes(i) && rows.some(row => row[i] === null) ? [i] : []
  );
}

/** Asks which of `columns` have an infinity, in one row, of a query whose list cannot be repeated. */
export function infinityProbe(
  sql: string,
  columnCount: number,
  columns: readonly number[]
): string {
  const names = Array.from({ length: columnCount }, (_, i) => `c${i}`).join(', ');
  const tests = columns.map(i => `max(typeof(c${i}) = 'real' AND abs(c${i}) = 9e999)`).join(', ');
  const text = stripComments(sql).trim().replace(/;$/, '');
  return `WITH darang_result(${names}) AS (${text}) SELECT ${tests} FROM darang_result`;
}

/** Puts the exact values in their places, an integer past 2^53 as its digits, and takes the added column away. */
export function applyExact(rows: unknown[][], { columns }: ExactRead): unknown[][] {
  return rows.map(row => {
    const values = row.slice(0, -1);
    const exact = JSON.parse(String(row.at(-1))) as (string | null)[];
    columns.forEach((column, i) => {
      const text = exact[i];
      if (text === null) return;
      if (text === '+' || text === '-') values[column] = text === '+' ? Infinity : -Infinity;
      else values[column] = Number.isSafeInteger(Number(text)) ? Number(text) : text;
    });
    return values;
  });
}

/** The bytes of a BLOB, which D1 sends as a list of numbers. No other value is a list. */
export const withBytes = (rows: readonly unknown[][]): unknown[][] =>
  rows.map(row => row.map(value => (Array.isArray(value) ? Buffer.from(value) : value)));

export const roundedReason = (names: readonly string[]): string =>
  `D1 sends whole numbers beyond 9007199254740991 rounded, so the values of ${names.join(', ')} can be wrong and the rows ` +
  `cannot be edited here. Read ${names.length === 1 ? 'it' : 'them'} with CAST(… AS TEXT) to see every digit.`;

export const infinityReason = (names: readonly string[]): string =>
  `D1 sends infinity as NULL, so a NULL in ${names.join(', ')} can be one and the rows cannot be edited here.`;
