// ──────────────────────────────────────────────
// SQLiteAdapter — SQL execution engine (query()).
// ──────────────────────────────────────────────

import type Database from 'better-sqlite3';
import { basename } from 'path';
import { splitStatements, tokenize } from '@host/shared/sql';
import { toNativeBindValues } from '@ext/dialect-sqlite/shared/family/sqliteBind';
import type { QueryResult, FieldInfo } from '@shared/types/query.types';
import { dedupeColumnNames, rowFromValues } from '@shared/utils/resultColumns';
import type { QueryExecOptions } from '@host/worker/dialect';
import type { SQLiteAdapter } from './SQLiteAdapter';
import type { TabRun } from './tabSessions';
import { isAboutWait } from './tabStatement';

/**
 * Counts bind placeholders (`?`, `?NNN`, `:name`, `$name`, `@name`) in one statement, so the
 * flat `params` array — the renderer concatenates every statement's values in document order —
 * can be sliced per statement. better-sqlite3 binds each prepared statement individually.
 * Delegates to the shared tokenizer's `parameter` token, same as `extractPlaceholders`.
 */
function countPlaceholders(sql: string): number {
  return tokenize(sql, 'sqlite').filter(t => t.type === 'parameter').length;
}

/**
 * True if a split fragment carries an actual statement — not just a trailing comment or
 * stray `;`. `splitStatements` emits `SELECT 1; -- note` as `['SELECT 1', '-- note']`, and
 * `db.prepare('-- note;')` throws "contains no statements", so comment-only fragments must be
 * dropped before execution.
 */
function isExecutableSql(sql: string): boolean {
  return tokenize(sql, 'sqlite').some(
    t => t.type !== 'comment' && t.type !== 'whitespace' && t.type !== 'punctuation'
  );
}

export interface SQLiteAdapterQueryMixin {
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

function extractTableFromSql(sql: string): string | null {
  // Remove block comments /* ... */
  let cleanSql = sql.replace(/\/\*[\s\S]*?\*\//g, '');
  // Remove line comments -- ...
  cleanSql = cleanSql.replace(/--.*$/gm, '');
  // Normalize whitespace
  cleanSql = cleanSql.trim().replace(/\s+/g, ' ');

  const match = cleanSql.match(
    /SELECT\s+[\s\S]+?\s+FROM\s+(?:(["'`]?)[a-zA-Z0-9_\-]+\1\.)?(["'`]?)([a-zA-Z0-9_\-]+)\2(?:\s+|$|WHERE|ORDER|LIMIT|GROUP|HAVING|JOIN)/i
  );
  return match ? match[3] : null;
}

/** Rows streamed per `onRowBatch` callback, and how many batches between event-loop yields. */
const STREAM_BATCH_ROWS = 500;
const BATCHES_PER_YIELD = 4;
/** How many buffered rows (no streaming callback) between event-loop yields. */
const BUFFERED_ROWS_PER_YIELD = 20_000;

const tick = () => new Promise<void>(resolve => setImmediate(resolve));

/**
 * Converts a BigInt outside JS safe-integer range to a decimal string, and one inside to a number.
 */
export function normalizeSqliteValue(val: unknown): unknown {
  if (typeof val === 'bigint') {
    if (val >= BigInt(Number.MIN_SAFE_INTEGER) && val <= BigInt(Number.MAX_SAFE_INTEGER)) {
      return Number(val);
    }
    return val.toString();
  }
  return val;
}

export function normalizeSqliteRow<T>(row: T): T {
  if (!row || typeof row !== 'object') return row;
  const record = row as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (typeof record[key] === 'bigint') record[key] = normalizeSqliteValue(record[key]);
  }
  return row;
}

export function normalizeInsertId(id: unknown): number | string | undefined {
  if (typeof id === 'bigint') {
    if (id === 0n) return undefined;
    if (id >= BigInt(Number.MIN_SAFE_INTEGER) && id <= BigInt(Number.MAX_SAFE_INTEGER)) {
      return Number(id);
    }
    return id.toString();
  }
  if (typeof id === 'number') {
    return id || undefined;
  }
  return undefined;
}

interface SingleQueryResult<T> extends QueryResult<T> {
  isReader: boolean;
}

async function runSingleQuery<T>(
  db: Database.Database,
  filePath: string,
  sql: string,
  params: unknown[],
  startTime: number,
  onRowBatch: ((rows: T[], set?: number) => void) | undefined,
  onFields: ((fields: FieldInfo[], set?: number) => void) | undefined,
  database: string | undefined,
  opts: {
    maxRows?: number;
    throwIfStopped: () => void;
    beforePrepare: (sql: string) => void;
    beforeRun: (statement: Database.Statement) => void;
  }
): Promise<SingleQueryResult<T>> {
  opts.throwIfStopped();
  opts.beforePrepare(sql);
  const stmt = db.prepare(sql);
  opts.beforeRun(stmt);
  stmt.safeIntegers(true);
  const bindParams = toNativeBindValues(params);

  const maxRows = opts.maxRows;
  const isCapped = typeof maxRows === 'number' && maxRows >= 0;

  if (!stmt.reader) {
    // DML/DDL — no rows returned
    const info = stmt.run(...bindParams);
    return {
      rows: [],
      fields: [],
      affectedRows: info.changes,
      insertId: normalizeInsertId(info.lastInsertRowid),
      executionTimeMs: Date.now() - startTime,
      sql,
      isReader: false
    };
  }

  // SELECT-like — stream rows off the statement with `stmt.iterate()` rather than materialising
  // the entire result set with `stmt.all()`. Between batches we yield to the event loop, which
  // both keeps the worker responsive and is the only point at which a `terminate()` request can
  // land (better-sqlite3 is otherwise fully synchronous).
  const columns = stmt.columns();
  const parsedTable = extractTableFromSql(sql) || '';
  const dbName = database || (filePath ? basename(filePath) : 'main');
  const names = dedupeColumnNames(columns.map(c => c.name));
  const fields: FieldInfo[] = columns.map((c, index) => ({
    name: names[index],
    type: c.type || 'TEXT',
    nullable: true,
    orgName: c.column || c.name,
    orgTable: c.table || parsedTable,
    database: c.database || dbName,
    // `id + 1 AS id` must not pass for the key: a save would go to another row.
    ...(c.column === null && { isExpression: true })
  }));
  if (onFields) onFields(fields);

  const buffered: T[] = [];
  let rowCount = 0;
  let truncated = false;
  let batch: T[] = [];
  let sinceYield = 0;
  const iter = stmt.raw().iterate(...bindParams) as IterableIterator<unknown[]>;

  try {
    for (const values of iter) {
      if (isCapped && rowCount >= maxRows!) {
        truncated = true;
        break;
      }
      rowCount++;
      const normalizedRow = normalizeSqliteRow(rowFromValues(names, values) as T);
      if (onRowBatch) {
        batch.push(normalizedRow);
        if (batch.length >= STREAM_BATCH_ROWS) {
          onRowBatch(batch);
          batch = [];
          if (++sinceYield >= BATCHES_PER_YIELD) {
            sinceYield = 0;
            await tick();
            opts.throwIfStopped();
          }
        }
      } else {
        buffered.push(normalizedRow);
        if (++sinceYield >= BUFFERED_ROWS_PER_YIELD) {
          sinceYield = 0;
          await tick();
          opts.throwIfStopped();
        }
      }
    }
    if (onRowBatch && batch.length > 0) onRowBatch(batch);
  } finally {
    // Release the statement's read lock if we bailed out mid-iteration.
    iter.return?.();
  }

  return {
    rows: onRowBatch ? [] : buffered,
    fields,
    affectedRows: 0,
    rowCount,
    insertId: undefined,
    executionTimeMs: Date.now() - startTime,
    sql,
    isReader: true,
    ...(truncated ? { truncated: true } : {})
  };
}

export const sqliteAdapterQueryMixin: SQLiteAdapterQueryMixin = {
  async query<T = Record<string, unknown>>(
    this: SQLiteAdapter,
    sql: string,
    params: unknown[] = [],
    database?: string,
    onRowBatch?: (rows: T[], set?: number) => void,
    onFields?: (fields: FieldInfo[], set?: number) => void,
    _mode?: 'sql' | 'dsl' | 'esql',
    _targetIndex?: string,
    opts?: QueryExecOptions
  ): Promise<QueryResult<T>> {
    this.requireDb();
    this.cancelRequested = false;

    const options = opts;
    const queryId = options?.queryId;
    if (queryId) {
      this.cancelledQueryIds.delete(queryId);
      this.runningQueryIds.add(queryId);
    }

    const isEphemeral = this.isEphemeral || this.filePath === ':memory:' || !this.filePath;
    const isReadOnly = !!options?.readOnly;
    const isBackground = !!options?.background;

    // Ephemeral (`:memory:` / temporary) databases are private to the main handle: a second
    // handle would open an unrelated empty database. Serialize queries on them with `memoryMutex`
    // so `PRAGMA query_only = ON` never leaks across yielding streams.
    const releaseMutex = isEphemeral ? await this.memoryMutex.acquire() : undefined;
    let queryOnlyActive = false;
    let prevQueryOnly = false;
    let tabRun: TabRun | undefined;
    let runningDb: Database.Database | undefined;
    let endUse: (() => void) | undefined;
    const throwIfStopped = () => {
      this.throwIfCancelled(queryId);
      if (tabRun?.isReleased() || (runningDb && this.handles.isInterrupted(runningDb))) {
        throw new Error('Query execution was interrupted: its tab or connection was closed.');
      }
    };
    /** Puts the handle back, once. Returns whether the tab has a transaction. */
    const finishRun = (): boolean | undefined => {
      const [end, run] = [endUse, tabRun];
      endUse = undefined;
      tabRun = undefined;
      end?.();
      const hasTransaction = run?.finish();
      this.passOnAttached();
      return hasTransaction;
    };
    /** The result as the tab gets it, once its handle is put back. */
    const finishTab = (result: QueryResult<T>): QueryResult<T> => {
      const openTransaction = finishRun();
      return openTransaction === undefined ? result : { ...result, openTransaction };
    };

    try {
      const trimmed = sql.trim();
      const startTime = Date.now();

      // Split multiple statements using dialect-aware parser, dropping comment-only fragments
      // (a trailing `-- note` after the last `;` splits into its own chunk that can't be prepared).
      const statements = splitStatements(trimmed, 'sqlite').filter(isExecutableSql);

      let targetDb: Database.Database;
      if (isEphemeral) {
        targetDb = this.requireDb();
        if (isReadOnly) {
          runningDb = targetDb;
          prevQueryOnly = !!targetDb.pragma('query_only', { simple: true });
          targetDb.pragma('query_only = ON');
          queryOnlyActive = true;
        }
      } else if (isReadOnly) {
        targetDb = this.getReadOnlyDb();
      } else if (isBackground && this.db?.inTransaction) {
        // Only while the user's transaction is open: outside one, the main handle keeps TEMP
        // objects visible and can't sit in a busy wait on a lock that this same thread holds.
        targetDb = this.getBackgroundDb();
      } else {
        targetDb = this.requireDb();
      }
      if (options?.sessionKey && !isReadOnly && !isBackground) {
        tabRun = this.tabSessions.start(options.sessionKey, statements);
        targetDb = tabRun.db;
      }
      runningDb = targetDb;
      endUse = this.handles.use(targetDb);
      const hooks = {
        throwIfStopped,
        beforePrepare: (statement: string) =>
          this.handles.settleWait(targetDb, isAboutWait(statement)),
        beforeRun: (statement: Database.Statement) => {
          if (targetDb === this.db) this.tabSessions.enterShared(statement, options?.sessionKey);
        }
      };

      if (statements.length === 0) {
        // Nothing but comments / whitespace.
        return finishTab({
          rows: [] as T[],
          fields: [],
          affectedRows: 0,
          insertId: undefined,
          executionTimeMs: Date.now() - startTime,
          sql: trimmed
        });
      }

      if (statements.length > 1) {
        // Execute every statement (so all side effects happen), then return the LAST statement's
        // rows/fields — matching the historical contract here and what pg/mysql surface for a
        // multi-statement script. `affectedRows` is summed across the run so "N rows affected"
        // still reflects the whole script. The flat `params` array is sliced per statement by
        // each one's placeholder count, rather than blindly forwarding the whole array to every
        // statement (which threw a RangeError) and an empty array to the last.
        let paramCursor = 0;
        let totalAffected = 0;
        let lastResult: SingleQueryResult<T> | undefined;

        for (let i = 0; i < statements.length; i++) {
          let stmtStr = statements[i];
          if (!stmtStr.endsWith(';')) stmtStr += ';';

          const count = countPlaceholders(stmtStr);
          const stmtParams = params.slice(paramCursor, paramCursor + count);
          paramCursor += count;

          const isLast = i === statements.length - 1;
          // Only the last statement's rows are delivered (earlier ones are executed for their effects),
          // so that is the one the cap applies to.
          const applyMaxRows = isLast ? options?.maxRows : undefined;
          const result = await runSingleQuery<T>(
            targetDb,
            this.filePath,
            stmtStr,
            stmtParams,
            isLast ? startTime : Date.now(),
            isLast ? onRowBatch : undefined,
            isLast ? onFields : undefined,
            database,
            { maxRows: applyMaxRows, ...hooks }
          );
          totalAffected += result.affectedRows ?? 0;
          lastResult = result;
        }

        const { isReader: _isReader, ...finalResult } = lastResult as SingleQueryResult<T>;
        return finishTab({
          ...finalResult,
          affectedRows: totalAffected,
          executionTimeMs: Date.now() - startTime,
          sql: trimmed
        });
      }

      // Single executable statement — run the split fragment (not `trimmed`) so a trailing
      // comment like `SELECT 1; -- note` doesn't reach `db.prepare` as a second "statement".
      const singleResult = await runSingleQuery<T>(
        targetDb,
        this.filePath,
        statements[0],
        params,
        startTime,
        onRowBatch,
        onFields,
        database,
        { maxRows: options?.maxRows, ...hooks }
      );
      const { isReader: _isReader, ...finalResult } = singleResult;
      return finishTab(finalResult);
    } catch (err) {
      throw this.tabSessions.explain(err, runningDb);
    } finally {
      if (queryOnlyActive) {
        try {
          runningDb?.pragma(`query_only = ${prevQueryOnly ? 'ON' : 'OFF'}`);
        } catch {
          /* ignore */
        }
      }
      finishRun();
      if (releaseMutex) {
        releaseMutex();
      }
      if (queryId) {
        this.runningQueryIds.delete(queryId);
        this.cancelledQueryIds.delete(queryId);
      }
    }
  }
};
