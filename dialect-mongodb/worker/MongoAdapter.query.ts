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
  mongoError,
  redactMongoQuery,
  redactMongoUris
} from '@ext/dialect-mongodb/shared';
import {
  parseMongoScript,
  scriptProblemText,
  type MongoStatement
} from '@ext/dialect-mongodb/shared/mongoScript';
import { documentRows } from '@ext/dialect-mongodb/shared/resultRows';
import type { MongoAdapter } from './MongoAdapter';
import { runMongoCommand, type MongoCommandContext } from './mongoCommandRunner';
import { assertMongoRunAllowed } from './mongoRunGuard';
import { NO_TIME_LIMIT } from './mongoRuns';
import { sendWrite, UNKNOWN_WRITE, withSentence } from './mongoWriteErrors';
import { writeNote } from './mongoWriteNote';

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
        asksFirst: this.asksFirst,
        confirmed: opts?.confirmed === true,
        database: this.databaseFor(database)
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
        const isWrite = guardMongoCommand(statement.command).access === 'write';
        let note: string | undefined;
        const result = await this.runStoppable(
          async (client, run) => {
            const sent = await sendWrite(run, () =>
              runStatement(statement, text, {
                client,
                database: this.databaseFor(database),
                run,
                rowCap: opts?.maxRows ?? DEFAULT_ROW_CAP,
                byteCap: RESULT_BYTE_CAP
              })
            );
            if (sent.kind === 'answered') return sent.value;
            note = writeNote(statement.command, sent.err, sent.isNumbered);
            throw sent.err;
          },
          { signal: stop.signal, ...(isWrite ? { maxTimeMs: NO_TIME_LIMIT } : {}) }
        ).catch((err: unknown) => {
          // Without an answer to the stop, the statement has not come back to say anything.
          if (isWrite && errorCode(err) === 'MONGO_STOP_UNCONFIRMED') note = UNKNOWN_WRITE;
          throw runFailure(err, note, stop.signal.aborted, place(set, statements.length));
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
  throw mongoError('MONGO_SYNTAX', scriptProblemText(parsed.error));
}

async function runStatement(
  { command, start, end }: MongoStatement,
  text: string,
  context: MongoCommandContext
): Promise<QueryResult> {
  // Before the command is sent: once it has written, nothing here may fail.
  const sql = redactMongoQuery(text.slice(start, end));
  const startedAt = performance.now();
  const {
    documents,
    affectedRows,
    truncated,
    messages = []
  } = await runMongoCommand(command, context);
  const { rows, fields, omittedFields, repeatedFields } = documentRows(documents);
  const notes = [
    ...messages,
    ...(omittedFields > 0 ? [`${omittedFields} more fields have no column.`] : []),
    ...(repeatedFields.length > 0 ? [repeatedText(repeatedFields)] : [])
  ];
  return {
    rows,
    fields,
    rowCount: rows.length,
    executionTimeMs: Math.round(performance.now() - startedAt),
    sql,
    ...(affectedRows === undefined ? {} : { affectedRows }),
    ...(truncated ? { truncated } : {}),
    ...(notes.length > 0 ? { messages: notes } : {})
  };
}

const NAMED_FIELDS = 5;

function repeatedText(names: readonly string[]): string {
  const shown = names.slice(0, NAMED_FIELDS).map(name => `"${name}"`);
  const more = names.length - shown.length;
  return (
    `Some documents have a field more than once: ${shown.join(', ')}` +
    `${more > 0 ? ` and ${more} more` : ''}. The row shows its last value.`
  );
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

/** Which of several statements it was; the ones before it have run. */
function place(at: number, total: number): string {
  return total > 1 ? `Statement ${at + 1} of ${total}: ` : '';
}

/** The error of a statement, with what is known to be written. A stopped run gets the host's codes for that. */
function runFailure(
  err: unknown,
  note: string | undefined,
  isStopped: boolean,
  where: string
): unknown {
  if (!(err instanceof Error)) return err;
  const code = errorCode(err);
  if (code === 'MONGO_STOPPED' && !note) return mongoError('ECANCEL', 'Query execution cancelled.');
  // The server repeats the whole command, documents included, when it is not allowed.
  const message = redactMongoUris(err.message).replace(
    /( to execute command) \{ "?(\w+)[\s\S]*$/,
    '$1 $2'
  );
  const text = `${where}${note ? withSentence(message, note) : message}`;
  if (code === 'MONGO_STOP_UNCONFIRMED') return mongoError('ESTOPUNCONFIRMED', text);
  if (isStopped && note) return mongoError('ESTOPPED', text);
  err.message = text;
  return err;
}
