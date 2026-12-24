// ──────────────────────────────────────────────
// MongoAdapter — the query mode: shell text to parsed commands, one result per statement.
// ──────────────────────────────────────────────

import type { QueryMode } from '@host/shared/dialects/queryExecution';
import type { QueryExecOptions } from '@host/worker/dialect';
import { log as rootLog } from '@host/worker/log';
import { errorCode } from '@shared/utils/errors';
import type { FieldInfo, QueryResult } from '@shared/types/query.types';
import {
  guardMongoCommand,
  asksBeforeDangerous,
  mongoError,
  redactMongoQuery,
  redactMongoUris
} from '@ext/dialect-mongodb/shared';
import { parseMongoScript, type MongoStatement } from '@ext/dialect-mongodb/shared/mongoScript';
import { documentRows } from '@ext/dialect-mongodb/shared/resultRows';
import type { MongoAdapter } from './MongoAdapter';
import { runMongoCommand, type MongoCommandContext } from './mongoCommandRunner';
import { assertMongoRunAllowed } from './mongoRunGuard';
import { NO_TIME_LIMIT } from './mongoRuns';

const log = rootLog.child('mongodb-query');

/** The documents one statement shows when the caller sets no limit. */
const DEFAULT_ROW_CAP = 10_000;
const RESULT_BYTE_CAP = 64 * 1024 * 1024;
const ROWS_PER_BATCH = 500;

type OnRows<T> = (rows: T[], set?: number) => void;
type OnFields = (fields: FieldInfo[], set?: number) => void;

export interface MongoAdapterQueryMixin {
  query<T = Record<string, unknown>>(
    text: string,
    params?: unknown[],
    database?: string,
    onRowBatch?: OnRows<T>,
    onFields?: OnFields,
    mode?: QueryMode,
    targetIndex?: string,
    opts?: QueryExecOptions
  ): Promise<QueryResult<T>>;
  /** Stops one run on the server; false when it is not running. */
  cancelQuery(queryId: string): Promise<boolean>;
  /** Stops every query of this connection. */
  terminate(): Promise<void>;
}

export const mongoAdapterQueryMixin: MongoAdapterQueryMixin & ThisType<MongoAdapter> = {
  async query<T = Record<string, unknown>>(
    text: string,
    _params?: unknown[],
    database?: string,
    onRowBatch?: OnRows<T>,
    onFields?: OnFields,
    _mode?: QueryMode,
    _targetIndex?: string,
    opts?: QueryExecOptions
  ): Promise<QueryResult<T>> {
    const statements = readStatements(text);
    assertMongoRunAllowed(
      statements.map(({ command }) => command),
      {
        readOnly: this.isReadOnly || opts?.readOnly === true,
        asksFirst: asksBeforeDangerous(this.connectionConfig),
        confirmed: opts?.confirmed === true
      }
    );
    log.debug('Running MongoDB statements', {
      connectionId: this.connectionConfig?.id,
      commands: statements.map(({ command }) => command.kind)
    });

    const stop = new AbortController();
    const runId = opts?.queryId ?? Symbol('query');
    this.queries.set(runId, stop);
    try {
      const results: QueryResult[] = [];
      for (const [set, statement] of statements.entries()) {
        const result = await this.runStoppable(
          (client, run) =>
            runStatement(statement, text, {
              client,
              database: this.databaseFor(database),
              run,
              rowCap: opts?.maxRows ?? DEFAULT_ROW_CAP,
              byteCap: RESULT_BYTE_CAP
            }),
          {
            signal: stop.signal,
            ...(guardMongoCommand(statement.command).access === 'write'
              ? { maxTimeMs: NO_TIME_LIMIT }
              : {})
          }
        ).catch((err: unknown) => {
          throw runFailure(err, set, statements.length);
        });
        results.push(
          onRowBatch ? streamed(result, set, onRowBatch as OnRows<unknown>, onFields) : result
        );
      }
      const [first, ...others] = results;
      return {
        ...(first ?? { rows: [], fields: [], rowCount: 0, executionTimeMs: 0, sql: '' }),
        ...(others.length > 0 ? { additionalResults: others } : {})
      } as QueryResult<T>;
    } finally {
      this.queries.delete(runId);
    }
  },

  async cancelQuery(queryId) {
    const stop = this.queries.get(queryId);
    // The run itself says how the stop went.
    stop?.abort();
    return stop !== undefined;
  },

  async terminate() {
    for (const stop of this.queries.values()) stop.abort();
  }
};

function readStatements(text: string): readonly MongoStatement[] {
  const parsed = parseMongoScript(text);
  if (parsed.ok) return parsed.statements;
  const { message, line, column } = parsed.error;
  throw mongoError('MONGO_SYNTAX', `Line ${line}, column ${column}: ${message}`);
}

async function runStatement(
  { command, start, end }: MongoStatement,
  text: string,
  context: MongoCommandContext
): Promise<QueryResult> {
  const startedAt = performance.now();
  const {
    documents,
    affectedRows,
    truncated,
    messages = []
  } = await runMongoCommand(command, context);
  const { rows, fields, omittedFields } = documentRows(documents);
  const notes = [
    ...messages,
    ...(omittedFields > 0 ? [`${omittedFields} more fields have no column.`] : [])
  ];
  return {
    rows,
    fields,
    rowCount: rows.length,
    executionTimeMs: Math.round(performance.now() - startedAt),
    sql: redactMongoQuery(text.slice(start, end)),
    ...(affectedRows === undefined ? {} : { affectedRows }),
    ...(truncated ? { truncated } : {}),
    ...(notes.length > 0 ? { messages: notes } : {})
  };
}

/** Sends the rows on and returns the result without them. */
function streamed(
  result: QueryResult,
  set: number,
  onRowBatch: OnRows<unknown>,
  onFields?: OnFields
): QueryResult {
  onFields?.(result.fields, set);
  for (let at = 0; at < result.rows.length; at += ROWS_PER_BATCH) {
    onRowBatch(result.rows.slice(at, at + ROWS_PER_BATCH), set);
  }
  return { ...result, rows: [] };
}

/** Which of several statements failed; the ones before it have run. A stopped run gets the host's code for that. */
function runFailure(err: unknown, at: number, total: number): unknown {
  if (!(err instanceof Error)) return err;
  const code = errorCode(err);
  if (code === 'MONGO_STOPPED') return mongoError('ECANCEL', 'Query execution cancelled.');
  if (code === 'MONGO_STOP_UNCONFIRMED') return mongoError('ESTOPUNCONFIRMED', err.message);
  // The server repeats the whole command, documents included, when it is not allowed.
  const message = redactMongoUris(err.message).replace(
    /( to execute command) \{ "?(\w+)[\s\S]*$/,
    '$1 $2'
  );
  err.message = total > 1 ? `Statement ${at + 1} of ${total}: ${message}` : message;
  return err;
}
