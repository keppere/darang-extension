// ──────────────────────────────────────────────
// D1Adapter — SQL execution engine (query()).
//
// D1's HTTP query endpoint returns the full result set as one JSON payload (no server-side
// cursor), so onRowBatch/onFields fire once with everything — the same limitation SQLiteAdapter
// already has relative to MySQL's cursor streaming. Multi-statement SQL is split client-side
// (matching SQLiteAdapter) and each statement is POSTed as its own request, so `?` params bind
// unambiguously — D1's endpoint doesn't cleanly support per-statement params within one
// concatenated multi-statement call.
// ──────────────────────────────────────────────

import { assessReadOnlySql, splitStatements } from '@host/shared/sql';
import type { DialectId } from '@shared/types/connection.types';
import type { QueryResult, FieldInfo } from '@shared/types/query.types';
import type { QueryExecOptions } from '@host/worker/dialect';
import type { D1Adapter } from './D1Adapter';
import type { D1QueryResult } from './D1Adapter.core';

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

function extractTableFromSql(sql: string): string | null {
  let cleanSql = sql.replace(/\/\*[\s\S]*?\*\//g, '');
  cleanSql = cleanSql.replace(/--.*$/gm, '');
  cleanSql = cleanSql.trim().replace(/\s+/g, ' ');

  const match = cleanSql.match(
    /SELECT\s+[\s\S]+?\s+FROM\s+(?:(["'`]?)[a-zA-Z0-9_\-]+\1\.)?(["'`]?)([a-zA-Z0-9_\-]+)\2(?:\s+|$|WHERE|ORDER|LIMIT|GROUP|HAVING|JOIN)/i
  );
  return match ? match[3] : null;
}

/** Statements whose D1 `results` array holds rows to display, rather than DML metadata only. */
function isReaderStatement(sql: string): boolean {
  return /^\s*(SELECT|WITH|PRAGMA|EXPLAIN)\b/i.test(sql);
}

/** Whether a single statement writes data or schema, using the shared read-only classifier. */
function isWriteStatement(sql: string, dialect: DialectId): boolean {
  return !assessReadOnlySql(sql, dialect, 'widget').allowed;
}

function withTrailingSemicolon(sql: string): string {
  return sql.endsWith(';') ? sql : `${sql};`;
}

/** Empty result for a statement buffered into an open transaction (nothing ran on D1 yet). */
function bufferedWriteResult<T>(sql: string, startTime: number): QueryResult<T> {
  return {
    rows: [],
    fields: [],
    affectedRows: 0,
    insertId: undefined,
    executionTimeMs: Date.now() - startTime,
    sql
  };
}

function mapD1Result<T>(
  sql: string,
  d1Result: D1QueryResult | undefined,
  startTime: number,
  database: string | undefined,
  maxRows?: number
): QueryResult<T> {
  const rawRows = (d1Result?.results ?? []) as T[];
  const isCapped = typeof maxRows === 'number' && maxRows >= 0;
  const isTruncated = isCapped && rawRows.length > maxRows;
  // D1's HTTP API returns the whole result in one JSON payload: maxRows can only cut
  // after the response. This limit protects the renderer and IPC, not the worker.
  const rows = isTruncated ? rawRows.slice(0, maxRows) : rawRows;

  if (isReaderStatement(sql)) {
    const parsedTable = extractTableFromSql(sql) || '';
    const firstRow = (rawRows[0] ?? rows[0]) as Record<string, unknown> | undefined;
    const fields: FieldInfo[] = firstRow
      ? Object.keys(firstRow).map(name => ({
          name,
          type: 'TEXT',
          nullable: true,
          orgName: name,
          orgTable: parsedTable,
          database: database || ''
        }))
      : [];

    return {
      rows,
      fields,
      affectedRows: 0,
      rowCount: rows.length,
      insertId: undefined,
      executionTimeMs: Date.now() - startTime,
      sql,
      ...(isTruncated ? { truncated: true } : {})
    };
  }

  return {
    rows: [],
    fields: [],
    affectedRows: d1Result?.meta?.changes ?? 0,
    insertId: d1Result?.meta?.last_row_id,
    executionTimeMs: Date.now() - startTime,
    sql
  };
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
    const trimmed = sql.trim();
    const startTime = Date.now();
    const queryId = opts?.queryId;
    const controller = new AbortController();

    if (queryId) {
      this.activeQueries.set(queryId, controller);
    }

    try {
      const statements = splitStatements(trimmed, this.dialect);
      const joinsTransaction = this.inTransaction && !opts?.background && !opts?.readOnly;

      if (statements.length > 1) {
        // Run all but last with no params (matches SQLiteAdapter's multi-statement semantics —
        // params only bind unambiguously to a single statement), return the last one's result.
        for (let i = 0; i < statements.length - 1; i++) {
          const stmt = statements[i];
          if (joinsTransaction && isWriteStatement(stmt, this.dialect)) {
            this.bufferWrite(database, stmt, []);
          } else {
            await this.execute(database, withTrailingSemicolon(stmt), [], controller);
          }
        }
        const lastStmt = statements[statements.length - 1];
        if (joinsTransaction && isWriteStatement(lastStmt, this.dialect)) {
          this.bufferWrite(database, lastStmt, params);
          const result = bufferedWriteResult<T>(lastStmt, startTime);
          if (onFields) onFields(result.fields);
          if (onRowBatch) onRowBatch(result.rows);
          return result;
        }
        const lastWithSemi = withTrailingSemicolon(lastStmt);
        const [lastResult] = await this.execute(database, lastWithSemi, params, controller);
        const result = mapD1Result<T>(lastWithSemi, lastResult, startTime, database, opts?.maxRows);
        if (onFields) onFields(result.fields);
        if (onRowBatch) onRowBatch(result.rows);
        return result;
      }

      if (
        joinsTransaction &&
        statements.length === 1 &&
        isWriteStatement(statements[0], this.dialect)
      ) {
        this.bufferWrite(database, statements[0], params);
        const result = bufferedWriteResult<T>(trimmed, startTime);
        if (onFields) onFields(result.fields);
        if (onRowBatch) onRowBatch(result.rows);
        return result;
      }

      const [d1Result] = await this.execute(database, trimmed, params, controller);
      const result = mapD1Result<T>(trimmed, d1Result, startTime, database, opts?.maxRows);
      if (onFields) onFields(result.fields);
      if (onRowBatch) onRowBatch(result.rows);
      return result;
    } finally {
      if (queryId && this.activeQueries.get(queryId) === controller) {
        this.activeQueries.delete(queryId);
      }
    }
  }
};
