// ──────────────────────────────────────────────
// D1Adapter — SQL execution engine (query()).
//
// D1's HTTP endpoint returns the full result set as one JSON payload (no server-side cursor), so onRowBatch/onFields fire once
// with everything. Several statements are split here, and each one is a request of its own, saved when it has run.
// Rows are read from `/raw`, which names the columns of an empty result and keeps two of one name apart.
// ──────────────────────────────────────────────

import { assessReadOnlySql, splitStatements } from '@host/shared/sql';
import type { QueryResult, FieldInfo } from '@shared/types/query.types';
import type { QueryExecOptions } from '@host/worker/dialect';
import { errorCode } from '@shared/utils/errors';
import { dedupeColumnNames, rowFromValues } from '@shared/utils/resultColumns';
import {
  countPlaceholders,
  isExecutableSql
} from '@ext/dialect-sqlite/shared/family/sqliteStatements';
import type { D1Adapter } from './D1Adapter';
import { exactRowId, type D1RawResult } from './D1Adapter.core';
import {
  applyExact,
  exactRead,
  infinityProbe,
  infinityReason,
  nullColumns,
  roundedColumns,
  roundedReason,
  withBytes
} from './exactRead';
import { columnSources, readSelect, type SelectShape } from './selectList';
import { bindStatement, isTransactionControl, NO_TRANSACTIONS } from './statement';

export interface D1AdapterQueryMixin {
  query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
    database?: string,
    onRowBatch?: (rows: T[], set?: number) => void,
    onFields?: (fields: FieldInfo[], set?: number) => void,
    mode?: 'sql' | 'dsl' | 'esql',
    targetIndex?: string,
    opts?: QueryExecOptions
  ): Promise<QueryResult<T>>;
}

/** Whether a single statement writes data or schema, using the shared read-only classifier. */
const isWrite = (sql: string): boolean => !assessReadOnlySql(sql, 'd1', 'widget').allowed;

interface ReadResult {
  columns: string[];
  rows: unknown[][];
  /** The columns, by index, whose values may be rounded. */
  rounded: number[];
  /** The columns, by index, with a null that is an infinity. */
  infinite: number[];
}

/** The rows of a result with every value as it is stored, as far as the text of the query allows to read them so. */
async function readExactly(
  first: D1RawResult,
  sql: string,
  shape: SelectShape | undefined,
  run: (sql: string) => Promise<D1RawResult>
): Promise<ReadResult> {
  const { columns } = first.results;
  const exact = shape && exactRead(sql, shape, columns, first.results.rows);
  const second = exact && (await unlessRefused(run(exact.sql)));
  const rows = second ? applyExact(second.results.rows, exact) : first.results.rows;
  const known = second ? exact.columns : [];
  return {
    columns,
    rows: withBytes(rows),
    rounded: roundedColumns(columns, rows).filter(i => !known.includes(i)),
    infinite: await findInfinities(sql, columns.length, nullColumns(sql, rows, known), run)
  };
}

/** The answer, or nothing when D1 refused the longer text: the first answer still stands. */
const unlessRefused = (answer: Promise<D1RawResult>): Promise<D1RawResult | undefined> =>
  answer.catch((err: unknown) => {
    if (errorCode(err) === 'ECANCEL') throw err;
    return undefined;
  });

/** Those of `columns` that have an infinity, or all of them when D1 does not say. */
async function findInfinities(
  sql: string,
  columnCount: number,
  columns: number[],
  run: (sql: string) => Promise<D1RawResult>
): Promise<number[]> {
  if (columns.length === 0) return [];
  const probe = await unlessRefused(run(infinityProbe(sql, columnCount, columns)));
  const [found] = probe?.results.rows ?? [];
  return found ? columns.filter((_, i) => found[i] === 1) : columns;
}

function fieldsOf(
  { columns, rounded, infinite }: ReadResult,
  names: string[],
  shape: SelectShape | undefined,
  database: string | undefined
): FieldInfo[] {
  const sources = shape && columnSources(shape, columns);
  return names.map((name, i) => {
    const column = sources?.[i].column;
    const isStored = shape?.table !== undefined && column !== undefined;
    return {
      name,
      type: 'TEXT',
      nullable: true,
      orgName: column ?? columns[i],
      orgTable: isStored ? shape.table : '',
      database: database ?? '',
      ...(!isStored && { isExpression: true }),
      ...(rounded.includes(i) && {
        isLossy: true,
        lossyReason: roundedReason(rounded.map(at => names[at]))
      }),
      ...(infinite.includes(i) && {
        isLossy: true,
        lossyReason: infinityReason(infinite.map(at => names[at]))
      })
    };
  });
}

/** Stopping a request does not stop D1: a statement that was sent may have run. */
function withStopNotice(err: unknown, sql: string): unknown {
  const wasSent = err instanceof Error && errorCode(err) === 'ECANCEL' && err.cause !== undefined;
  if (!wasSent || !isWrite(sql)) return err;
  return Object.assign(
    new Error(
      'Darang stopped waiting, but the statement had already been sent and D1 may have run it. Check the data before you run it again.',
      { cause: err }
    ),
    // The code whose message the tab shows.
    { code: 'ESTOPUNCONFIRMED' }
  );
}

export const d1AdapterQueryMixin: D1AdapterQueryMixin = {
  async query<T = Record<string, unknown>>(
    this: D1Adapter,
    sql: string,
    params: unknown[] = [],
    database?: string,
    onRowBatch?: (rows: T[], set?: number) => void,
    onFields?: (fields: FieldInfo[], set?: number) => void,
    _mode?: 'sql' | 'dsl' | 'esql',
    _targetIndex?: string,
    opts?: QueryExecOptions
  ): Promise<QueryResult<T>> {
    const startTime = Date.now();
    const controller = new AbortController();
    const queryId = opts?.queryId;
    const joinsTransaction = this.inTransaction && !opts?.background && !opts?.readOnly;
    const statements = splitStatements(sql.trim(), this.dialect).filter(isExecutableSql);
    if (statements.some(isTransactionControl)) throw new Error(NO_TRANSACTIONS);

    const runOne = async (statement: string, values: unknown[]): Promise<QueryResult<T>> => {
      const withoutRows = (affectedRows = 0, insertId?: number): QueryResult<T> => ({
        rows: [],
        fields: [],
        affectedRows,
        insertId,
        executionTimeMs: Date.now() - startTime,
        sql: statement
      });
      if (joinsTransaction && isWrite(statement)) {
        this.bufferWrite(database, statement, values);
        return withoutRows();
      }
      const run = (text: string) =>
        this.executeRaw(database, bindStatement(text, values), controller);
      const first = await run(statement).catch((err: unknown) => {
        throw withStopNotice(err, statement);
      });
      if (first.results.columns.length === 0) {
        return withoutRows(first.meta?.changes ?? 0, exactRowId(first.meta?.last_row_id));
      }

      const shape = readSelect(statement);
      const read = await readExactly(first, statement, shape, run);
      const names = dedupeColumnNames(read.columns);
      // The whole result has come already: a limit spares the window, not the worker.
      const isTruncated = opts?.maxRows !== undefined && read.rows.length > opts.maxRows;
      const rows = isTruncated ? read.rows.slice(0, opts.maxRows) : read.rows;
      const fields = fieldsOf(read, names, shape, database);
      const lossyReasons = new Set(fields.flatMap(field => field.lossyReason ?? []));
      return {
        ...withoutRows(),
        rows: rows.map(values => rowFromValues(names, values) as T),
        fields,
        rowCount: rows.length,
        ...(lossyReasons.size > 0 && { messages: [...lossyReasons] }),
        ...(isTruncated && { truncated: true })
      };
    };

    if (queryId) this.activeQueries.set(queryId, controller);
    try {
      let result: QueryResult<T> = {
        rows: [],
        fields: [],
        affectedRows: 0,
        executionTimeMs: 0,
        sql: sql.trim()
      };
      let affectedRows = 0;
      let paramCursor = 0;
      for (const [i, statement] of statements.entries()) {
        const isLast = i === statements.length - 1;
        const end = isLast ? params.length : paramCursor + countPlaceholders(statement);
        result = await runOne(statement, params.slice(paramCursor, end));
        paramCursor = end;
        affectedRows += result.affectedRows ?? 0;
      }
      onFields?.(result.fields);
      onRowBatch?.(result.rows);
      return result.fields.length > 0 ? result : { ...result, affectedRows };
    } finally {
      if (queryId && this.activeQueries.get(queryId) === controller) {
        this.activeQueries.delete(queryId);
      }
    }
  }
};
