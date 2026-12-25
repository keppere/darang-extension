import { databaseText, twiceIn } from '@ext/http/shared/databaseText';
import { MAX_DATA_COLUMNS } from '@ext/http/shared/run/dataFile';
import type { DatabaseQuery, RunRows } from '@ext/http/shared/run/run.types';
import type { RunReadOnlyQuery } from '../checks/databaseChecks';

/** Fewer than a file may have: a query without a limit is easily written. */
export const MAX_QUERY_ROWS = 1000;
const QUERY_TIMEOUT_MS = 60_000;

/** Asks a saved connection for the rows of a run, or says why they cannot be used. */
export async function queryRunRows(
  { connectionId, database, sql }: DatabaseQuery,
  runQuery: RunReadOnlyQuery
): Promise<RunRows> {
  const limit = AbortSignal.timeout(QUERY_TIMEOUT_MS);
  const found = await runQuery({
    connectionId,
    database,
    sql,
    maxRows: MAX_QUERY_ROWS,
    signal: limit
  }).catch((err: unknown) => {
    if (!limit.aborted) throw err;
    throw new Error(`The query took longer than ${QUERY_TIMEOUT_MS / 1000} s.`, { cause: err });
  });
  const { columns, rows, isCut } = found;
  if (rows.length === 0) throw new Error('The query finds no row.');
  if (isCut) {
    throw new Error(
      `The query finds more than ${MAX_QUERY_ROWS.toLocaleString('en')} rows. Add a limit to it.`
    );
  }
  if (columns.length > MAX_DATA_COLUMNS) {
    throw new Error(`The query has more than ${MAX_DATA_COLUMNS} columns.`);
  }
  const unnamed = columns.findIndex(name => name.trim() === '');
  if (unnamed !== -1) {
    throw new Error(`Column ${unnamed + 1} of the query has no name. Give it one with AS.`);
  }
  const twice = twiceIn(columns);
  if (twice !== undefined) {
    throw new Error(`Two columns are called "${twice}". Give one another name with AS.`);
  }
  return {
    columns,
    rows: rows.map(row =>
      row.map((value, index) => {
        if (value === null || value === undefined) return undefined;
        const text = databaseText(value);
        if (text === undefined)
          throw new Error(`Column "${columns[index]}" has a value that is not text.`);
        return text;
      })
    )
  };
}
