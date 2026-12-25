import type { DatabaseCheck } from '../collection.types';
import { databaseText } from '../databaseText';
import { compareDecimals, isDecimal } from './decimal';

/** What a query found, as the driver gave it. */
export interface QueryRows {
  columns: readonly string[];
  /** The type of each column, as its database calls it. */
  types: readonly string[];
  rows: readonly (readonly unknown[])[];
  /** There were more. */
  isCut: boolean;
}

export interface DatabaseFinding {
  isPassed: boolean;
  /** Not masked yet. */
  actual?: string;
  /** Said instead, when there was nothing to compare. */
  problem?: string;
}

const NUMERIC_TYPE = /int|serial|numeric|decimal|number|float|double|real|money/i;

const problem = (text: string): DatabaseFinding => ({ isPassed: false, problem: text });

function compare(
  { operator }: Pick<DatabaseCheck, 'operator'>,
  actual: string,
  expected: string,
  isNumber: boolean
): DatabaseFinding {
  switch (operator) {
    case 'equals':
    case 'not-equals': {
      const isSame = actual === expected || (isNumber && compareDecimals(actual, expected) === 0);
      return { isPassed: isSame === (operator === 'equals'), actual };
    }
    case 'contains':
      return { isPassed: actual.includes(expected), actual };
    case 'greater':
    case 'less': {
      if (!isDecimal(expected)) return problem('What is expected is not a number.');
      const order = compareDecimals(actual, expected);
      if (order === undefined) return { isPassed: false, problem: 'The value is not a number.' };
      return { isPassed: operator === 'greater' ? order > 0 : order < 0, actual };
    }
    default:
      return operator satisfies never;
  }
}

function countFinding(
  check: DatabaseCheck,
  { rows, isCut }: QueryRows,
  expected: string
): DatabaseFinding {
  if (!isDecimal(expected)) return problem('What is expected is not a number.');
  const count = String(rows.length);
  if (!isCut) return compare(check, count, expected, true);
  // There is at least one more than were read, which can be enough to know.
  const isAbove = (compareDecimals(count, expected) ?? -1) >= 0;
  if (!isAbove || check.operator === 'contains') {
    return problem(
      `The query finds more than ${count} rows. Count them in the query, and check the value.`
    );
  }
  const isPassed = check.operator === 'greater' || check.operator === 'not-equals';
  return { isPassed, actual: `more than ${count}` };
}

/** Compares what the query of a check found with what is expected. */
export function databaseFinding(
  check: DatabaseCheck,
  found: QueryRows,
  expected: string
): DatabaseFinding {
  if (check.measure === 'row-count') return countFinding(check, found, expected);
  const [row] = found.rows;
  if (!row || row.length === 0) return problem('The query finds no row.');
  // Rows come by column name, so one of the two values is lost, and nothing tells which.
  if (found.columns.indexOf(found.columns[0], 1) !== -1) {
    return problem(`Two columns are called "${found.columns[0]}". Give one another name with AS.`);
  }
  const [value] = row;
  // It is equal to nothing, and to no text that reads the same.
  if (value === null || value === undefined) {
    const isCompared = check.operator === 'equals' || check.operator === 'not-equals';
    if (isCompared && expected.trim().toUpperCase() === 'NULL') {
      return problem(
        'The value is NULL, which nothing is compared with. Use IS NULL or IS NOT NULL in the query, and check the number of rows.'
      );
    }
    return { isPassed: check.operator === 'not-equals', actual: 'NULL' };
  }
  const actual = databaseText(value);
  if (actual === undefined) return problem('The value is not text, and cannot be compared.');
  const isNumber =
    typeof value === 'number' || typeof value === 'bigint' || NUMERIC_TYPE.test(found.types[0]);
  return compare(check, actual, expected, isNumber);
}
