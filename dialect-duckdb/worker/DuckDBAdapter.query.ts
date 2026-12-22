// ──────────────────────────────────────────────
// DuckDBAdapter — SQL execution engine (query()).
//
// A script is split with the shared dialect-aware splitter and run statement by statement, because the driver's
// own multi-statement `run` returns only the last result. Rows are read chunk by chunk (2048 rows) off a lazy
// stream, so `maxRows` stops the engine instead of materialising a huge result, and `interrupt()` lands between
// and inside chunks.
// ──────────────────────────────────────────────

import { ResultReturnType, type DuckDBConnection, type DuckDBResult } from '@duckdb/node-api';
import type { FieldInfo, QueryResult } from '@shared/types/query.types';
import { splitStatements, tokenize } from '@host/shared/sql';
import type { QueryExecOptions } from '@host/worker/dialect';
import type { DuckDBAdapter } from './DuckDBAdapter';
import { cancelledError, duckdbError, toDuckdbError } from '@ext/dialect-duckdb/shared';
import { verifyDuckDBReadOnly } from './duckdbReadOnlyCheck';
import {
  bindParameters,
  convertChunkRows,
  fieldTypeName,
  rowsToObjects,
  temporalKind
} from './duckdbValues';

export const DUCKDB_INTERNAL_TRUSTED = Symbol('DUCKDB_INTERNAL_TRUSTED');

export interface DuckdbInternalQueryOptions extends QueryExecOptions {
  [DUCKDB_INTERNAL_TRUSTED]?: boolean;
}

export interface DuckDBAdapterQueryMixin {
  query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
    database?: string,
    onRowBatch?: (rows: T[], set?: number) => void,
    onFields?: (fields: FieldInfo[], set?: number) => void,
    mode?: 'sql' | 'dsl' | 'esql',
    targetIndex?: string,
    opts?: DuckdbInternalQueryOptions
  ): Promise<QueryResult<T>>;
}

/** Counts bind placeholders in one statement so the flat `params` array can be sliced per statement. */
function countPlaceholders(sql: string): number {
  return tokenize(sql, 'duckdb').filter(t => t.type === 'parameter').length;
}

/** True if a split fragment carries an actual statement, not just a trailing comment or a stray `;`. */
function isExecutableSql(sql: string): boolean {
  return tokenize(sql, 'duckdb').some(
    t => t.type !== 'comment' && t.type !== 'whitespace' && t.type !== 'punctuation'
  );
}

/** A statement that moves the session's current database, after which Darang's cached `USE` is stale. */
const CHANGES_CURRENT_DATABASE = /^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*(?:use|attach|detach)\b/i;

/** Matches statements whose leading command is INSTALL or FORCE INSTALL. */
function isInstallStatement(sql: string): boolean {
  const tokens = tokenize(sql, 'duckdb').filter(
    t => t.type !== 'comment' && t.type !== 'whitespace'
  );
  if (tokens.length === 0) return false;
  const first = tokens[0].value.toLowerCase();
  if (first === 'install') return true;
  if (first === 'force' && tokens.length > 1 && tokens[1].value.toLowerCase() === 'install') {
    return true;
  }
  return false;
}

interface StatementOutcome<T> {
  rows: T[];
  fields: FieldInfo[];
  affectedRows: number;
  rowCount: number;
  truncated: boolean;
}

async function runStatement<T>(
  adapter: DuckDBAdapter,
  conn: DuckDBConnection,
  stmt: string,
  params: unknown[],
  deliver: {
    onRowBatch?: (rows: T[], set?: number) => void;
    onFields?: (fields: FieldInfo[], set?: number) => void;
    maxRows?: number;
  } | null,
  queryId: string | undefined
): Promise<StatementOutcome<T>> {
  adapter.throwIfCancelled(queryId);
  let result: DuckDBResult;
  if (params.length > 0) {
    const prepared = await conn.prepare(stmt);
    bindParameters(prepared, params);
    result = await prepared.stream();
  } else {
    result = await conn.stream(stmt);
  }

  try {
    if (result.returnType !== ResultReturnType.QUERY_RESULT) {
      // INSERT/UPDATE/DELETE report a changed-row count; DDL and SET report nothing. The statement runs when
      // its first chunk is requested, and `rowsChanged` is only valid afterwards.
      await result.fetchChunk();
      return {
        rows: [],
        fields: [],
        affectedRows: result.returnType === ResultReturnType.CHANGED_ROWS ? result.rowsChanged : 0,
        rowCount: 0,
        truncated: false
      };
    }

    const names = result.deduplicatedColumnNames();
    const types = result.columnTypes();
    const fields: FieldInfo[] = names.map((name, i) => ({
      name,
      type: fieldTypeName(types[i]),
      nullable: true,
      database: adapter.dbName,
      temporal: temporalKind(types[i])
    }));
    if (deliver?.onFields) deliver.onFields(fields);

    const buffered: T[] = [];
    let rowCount = 0;
    let truncated = false;
    const maxRows = deliver?.maxRows;
    const capped = typeof maxRows === 'number' && maxRows >= 0;

    for (;;) {
      const chunk = await result.fetchChunk();
      if (!chunk || chunk.rowCount === 0) break;
      if (!deliver) continue; // a statement whose rows are not wanted is still run to completion

      let rows = rowsToObjects<T>(convertChunkRows(chunk, types), names);
      if (capped) {
        const remaining = maxRows! - rowCount;
        if (remaining <= 0) {
          truncated = true;
          break;
        }
        if (rows.length > remaining) {
          rows = rows.slice(0, remaining);
          truncated = true;
        }
      }
      rowCount += rows.length;
      if (deliver.onRowBatch) deliver.onRowBatch(rows);
      else buffered.push(...rows);
      if (truncated) break;
      adapter.throwIfCancelled(queryId);
    }

    return {
      rows: deliver?.onRowBatch ? [] : buffered,
      fields: deliver ? fields : [],
      affectedRows: 0,
      rowCount,
      truncated
    };
  } finally {
    // Closing a stream that was not read to the end stops the engine working on the rest.
    result.closeSync();
  }
}

export const duckdbAdapterQueryMixin: DuckDBAdapterQueryMixin = {
  async query<T = Record<string, unknown>>(
    this: DuckDBAdapter,
    sql: string,
    params: unknown[] = [],
    database?: string,
    onRowBatch?: (rows: T[], set?: number) => void,
    onFields?: (fields: FieldInfo[], set?: number) => void,
    _mode?: 'sql' | 'dsl' | 'esql',
    _targetIndex?: string,
    opts?: DuckdbInternalQueryOptions
  ): Promise<QueryResult<T>> {
    this.requireMain();
    const queryId = opts?.queryId ?? this.allocateQueryId();
    this.cancelledQueryIds.delete(queryId);

    // Background work (chart widgets, AI tools) and read-only runs never share the user's session, so they can
    // neither join its open transaction nor leave a `USE` or a temp table behind in it.
    const isolated = !!(opts?.background || opts?.readOnly);
    let conn: DuckDBConnection | null = null;
    let release: (() => void) | undefined;
    let readOnlyTx = false;
    const startTime = Date.now();
    const trimmed = sql.trim();

    try {
      if (isolated) {
        this.queued.add(queryId);
        try {
          conn = await this.newConnection();
        } finally {
          this.queued.delete(queryId);
        }
        this.throwIfCancelled(queryId);
      } else {
        // The user's connection runs one statement at a time; a second query waits for its turn.
        this.queued.add(queryId);
        release = await this.mainLock.acquire();
        this.queued.delete(queryId);
        this.throwIfCancelled(queryId);
        conn = this.requireMain();
      }
      this.running.set(queryId, conn);
      await this.applyUse(conn, database, isolated);
      if (opts?.readOnly) {
        const isTrusted = Boolean((opts as DuckdbInternalQueryOptions)?.[DUCKDB_INTERNAL_TRUSTED]);
        if (!isTrusted) {
          const check = await verifyDuckDBReadOnly(conn, trimmed);
          if (!check.allowed) {
            const err = new Error(check.reason ?? 'Query is not allowed in read-only mode.');
            (err as { code?: string }).code = 'DUCKDB_TRANSACTION_CONTEXT';
            throw err;
          }
        }
        await conn.run('BEGIN TRANSACTION READ ONLY');
        readOnlyTx = true;
      }

      const statements = splitStatements(trimmed, 'duckdb').filter(isExecutableSql);
      if (statements.length === 0) {
        return {
          rows: [] as T[],
          fields: [],
          affectedRows: 0,
          insertId: undefined,
          executionTimeMs: Date.now() - startTime,
          sql: trimmed
        };
      }

      if (!this.allowExtensionInstall) {
        for (const stmt of statements) {
          if (isInstallStatement(stmt)) {
            throw duckdbError(
              'DUCKDB_BAD_OPTION',
              "Extension installs are off for this connection. Turn on 'Allow DuckDB to download and install extensions' in the connection options to install one."
            );
          }
        }
      }

      let paramCursor = 0;
      let totalAffected = 0;
      let last: StatementOutcome<T> | undefined;
      for (let i = 0; i < statements.length; i++) {
        const stmt = statements[i];
        const count = countPlaceholders(stmt);
        const stmtParams = params.slice(paramCursor, paramCursor + count);
        paramCursor += count;
        const isLast = i === statements.length - 1;
        // Only the last statement's rows are delivered; the earlier ones run for their effects.
        last = await runStatement<T>(
          this,
          conn,
          stmt,
          stmtParams,
          isLast ? { onRowBatch, onFields, maxRows: opts?.maxRows } : null,
          queryId
        );
        totalAffected += last.affectedRows;
        if (!isolated && CHANGES_CURRENT_DATABASE.test(stmt)) this.currentUse = undefined;
      }

      const outcome = last as StatementOutcome<T>;
      return {
        rows: outcome.rows,
        fields: outcome.fields,
        affectedRows: totalAffected,
        rowCount: outcome.rowCount,
        insertId: undefined,
        executionTimeMs: Date.now() - startTime,
        sql: trimmed,
        ...(outcome.truncated ? { truncated: true } : {})
      };
    } catch (err) {
      if (this.cancelledQueryIds.has(queryId)) throw cancelledError();
      throw toDuckdbError(err);
    } finally {
      if (readOnlyTx && conn) {
        try {
          await conn.run('ROLLBACK');
        } catch {
          /* the transaction ended with the connection */
        }
      }
      if (isolated && conn) {
        try {
          conn.closeSync();
        } catch {
          /* ignore */
        }
      }
      this.queued.delete(queryId);
      this.running.delete(queryId);
      this.cancelledQueryIds.delete(queryId);
      release?.();
    }
  }
};
