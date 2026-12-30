// ──────────────────────────────────────────────
// ElasticsearchAdapter — Query execution engine (query()).
// ──────────────────────────────────────────────

import type { QueryResult, FieldInfo } from '@shared/types/query.types';
import type { QueryExecOptions } from '@host/worker/dialect';
import type { ElasticsearchAdapter } from './ElasticsearchAdapter';
import type { EsqlResponse } from './ElasticsearchAdapter.core';
import { executeDsl } from './dslQuery';
import { ES_MAX_PAGE_SIZE, checkSignal, handleQueryError } from './queryRun';

export interface ElasticsearchAdapterQueryMixin {
  query<T = Record<string, unknown>>(
    text: string,
    params?: unknown[],
    database?: string,
    onRowBatch?: (rows: T[], set?: number) => void,
    onFields?: (fields: FieldInfo[]) => void,
    mode?: 'sql' | 'dsl' | 'esql',
    targetIndex?: string,
    opts?: QueryExecOptions
  ): Promise<QueryResult<T>>;
}

async function querySql<T>(
  adapter: ElasticsearchAdapter,
  text: string,
  params: unknown[] = [],
  database?: string,
  onRowBatch?: (rows: T[]) => void,
  onFields?: (fields: FieldInfo[]) => void,
  opts?: QueryExecOptions,
  signal?: AbortSignal
): Promise<QueryResult<T>> {
  const startTime = Date.now();
  const client = adapter.requireClient();
  let cursor: string | undefined;

  const rows: T[] = [];
  let rowCount = 0;
  let currentBatch: T[] = [];

  const processRowSet = (rawRows: unknown[][], cols: Array<{ name: string; type: string }>) => {
    for (const rawRow of rawRows) {
      const rowObj: Record<string, unknown> = {};
      for (let i = 0; i < cols.length; i++) {
        rowObj[cols[i].name] = rawRow[i];
      }
      rowCount++;
      if (onRowBatch) {
        currentBatch.push(rowObj as T);
        if (currentBatch.length >= 100) {
          onRowBatch(currentBatch);
          currentBatch = [];
        }
      } else {
        rows.push(rowObj as T);
      }
    }
  };

  const isCapped = typeof opts?.maxRows === 'number' && opts.maxRows >= 0;
  const maxRows = isCapped ? opts!.maxRows! : undefined;
  let truncated = false;

  try {
    const isExplain = /^EXPLAIN\s+/i.test(text.trim());
    if (isExplain) {
      const cleanSql = text
        .trim()
        .replace(/^EXPLAIN\s+(FORMAT\s*=\s*JSON\s+)?/i, '')
        .replace(/;\s*$/, '');
      const translated = await client.sql.translate(
        {
          query: cleanSql
        },
        { signal }
      );
      checkSignal(signal);
      const explainDslStr = JSON.stringify(translated, null, 2);
      const fields: FieldInfo[] = [
        {
          name: 'EXPLAIN',
          type: 'json',
          nullable: false,
          orgName: 'EXPLAIN',
          orgTable: '',
          database: database || adapter.clusterName || 'elasticsearch'
        }
      ];
      if (onFields) onFields(fields);
      let expRowCount = 1;
      let expTruncated = false;
      let deliveredRows: T[] = [{ EXPLAIN: explainDslStr } as unknown as T];
      if (isCapped && maxRows! < 1) {
        expTruncated = true;
        deliveredRows = [];
        expRowCount = 0;
      }
      if (onRowBatch && deliveredRows.length > 0) onRowBatch(deliveredRows);
      return {
        rows: onRowBatch ? [] : deliveredRows,
        fields,
        affectedRows: 0,
        rowCount: expRowCount,
        executionTimeMs: Date.now() - startTime,
        sql: text,
        ...(expTruncated ? { truncated: true } : {})
      };
    }

    const firstRes = await client.sql.query(
      {
        query: text,
        params: params && params.length > 0 ? params : undefined,
        format: 'json',
        ...(isCapped ? { fetch_size: Math.min(maxRows! + 1, ES_MAX_PAGE_SIZE) } : {})
      },
      { signal }
    );
    // Remember the cursor before anything can throw so `finally` always frees it on the server.
    cursor = firstRes.cursor;
    checkSignal(signal);

    const columns = firstRes.columns || [];
    const fields: FieldInfo[] = columns.map(c => ({
      name: c.name,
      type: c.type,
      nullable: true,
      orgName: c.name,
      orgTable: '',
      database: database || adapter.clusterName || 'elasticsearch'
    }));

    if (onFields) {
      onFields(fields);
    }

    const rawRows = firstRes.rows || [];
    if (isCapped) {
      // Pages are at most ES_MAX_PAGE_SIZE: keep paging until one row beyond the cap is held (that
      // surplus row is what proves the result was cut) or the cursor ends. Whatever cursor is left
      // is closed in `finally`.
      let collected: unknown[][] = rawRows;
      while (cursor && collected.length < maxRows! + 1) {
        checkSignal(signal);
        const nextRes = await client.sql.query({ cursor, format: 'json' }, { signal });
        cursor = nextRes.cursor;
        checkSignal(signal);
        if (nextRes.rows && nextRes.rows.length > 0) {
          collected = collected.concat(nextRes.rows);
        }
      }
      if (collected.length > maxRows!) {
        truncated = true;
        collected = collected.slice(0, maxRows!);
      }
      if (collected.length > 0) {
        processRowSet(collected, columns);
      }
    } else {
      if (rawRows.length > 0) {
        processRowSet(rawRows, columns);
      }
      while (cursor) {
        checkSignal(signal);
        const nextRes = await client.sql.query(
          {
            cursor,
            format: 'json'
          },
          { signal }
        );
        cursor = nextRes.cursor;
        checkSignal(signal);
        if (nextRes.rows && nextRes.rows.length > 0) {
          processRowSet(nextRes.rows, columns);
        }
      }
    }

    if (onRowBatch && currentBatch.length > 0) {
      onRowBatch(currentBatch);
      currentBatch = [];
    }

    checkSignal(signal);

    return {
      rows: onRowBatch ? [] : rows,
      fields,
      affectedRows: 0,
      rowCount,
      executionTimeMs: Date.now() - startTime,
      sql: text,
      ...(truncated ? { truncated: true } : {})
    };
  } catch (err) {
    throw handleQueryError(err, signal);
  } finally {
    if (cursor) {
      if (typeof client.sql?.clearCursor === 'function') {
        try {
          await client.sql.clearCursor({ cursor });
        } catch {
          // Ignore cursor cleanup errors
        }
      }
    }
  }
}

/** The limit of the server that ended an ES|QL result, if one may have: its default one, or the most it ever returns. */
function reachedServerLimit(rowCount: number, warnings: string[] | null): number | undefined {
  if (rowCount >= ES_MAX_PAGE_SIZE) return rowCount;
  const added = /adding default limit of \[(\d+)\]/.exec(warnings?.join('\n') ?? '');
  return added && rowCount >= Number(added[1]) ? rowCount : undefined;
}

async function queryEsql<T>(
  adapter: ElasticsearchAdapter,
  text: string,
  params: unknown[] = [],
  database?: string,
  onRowBatch?: (rows: T[]) => void,
  onFields?: (fields: FieldInfo[]) => void,
  opts?: QueryExecOptions,
  signal?: AbortSignal
): Promise<QueryResult<T>> {
  const startTime = Date.now();
  const client = adapter.requireClient();

  const isCapped = typeof opts?.maxRows === 'number' && opts.maxRows >= 0;
  const maxRows = isCapped ? opts!.maxRows! : undefined;

  try {
    const cleanQuery = text.trim().replace(/;\s*$/, '');
    let effectiveQuery = cleanQuery;
    let appendedLimit: number | undefined;
    if (isCapped) {
      // `| LIMIT n` is appended on its own line, so a trailing `// comment` cannot swallow it. A
      // query that already pipes into LIMIT keeps its own. ES|QL never returns more than
      // ES_MAX_PAGE_SIZE rows, so a larger cap asks for that many and a full page counts as cut.
      const hasLimit = /\|\s*LIMIT\b/i.test(cleanQuery);
      if (!hasLimit) {
        appendedLimit = Math.min(maxRows! + 1, ES_MAX_PAGE_SIZE);
        effectiveQuery = `${cleanQuery}\n| LIMIT ${appendedLimit}`;
      }
    }

    const { body: res, warnings } = await client.transport.request<EsqlResponse>(
      {
        method: 'POST',
        path: '/_query?format=json',
        // `?`, `?N` and `?name` all arrive here rewritten to positional `?`, with the values in
        // order of appearance: the same flat array every other dialect gets.
        body: {
          query: effectiveQuery,
          ...(Array.isArray(params) && params.length > 0 ? { params } : {})
        }
      },
      { signal, meta: true }
    );
    checkSignal(signal);

    const columns = res.columns || [];
    const fields: FieldInfo[] = columns.map(c => ({
      name: c.name,
      type: c.type,
      nullable: true,
      orgName: c.name,
      orgTable: '',
      database: database || adapter.clusterName || 'elasticsearch'
    }));

    if (onFields) onFields(fields);

    let rawValues = res.values || [];
    const limit = reachedServerLimit(rawValues.length, warnings);
    let truncated = false;
    if (
      isCapped &&
      appendedLimit !== undefined &&
      appendedLimit < maxRows! + 1 &&
      rawValues.length >= appendedLimit
    ) {
      // The page limit, not the cap, ended the result: more rows may exist.
      truncated = true;
    }
    if (isCapped && rawValues.length > maxRows!) {
      // Cut after the response if surplus rows were returned (e.g. query had its own LIMIT or wasn't safe to append LIMIT)
      truncated = true;
      rawValues = rawValues.slice(0, maxRows!);
    }

    const rows: T[] = [];
    let currentBatch: T[] = [];

    for (const valRow of rawValues) {
      const rowObj: Record<string, unknown> = {};
      for (let i = 0; i < columns.length; i++) {
        rowObj[columns[i].name] = valRow[i];
      }
      if (onRowBatch) {
        currentBatch.push(rowObj as T);
        if (currentBatch.length >= 100) {
          onRowBatch(currentBatch);
          currentBatch = [];
        }
      } else {
        rows.push(rowObj as T);
      }
    }

    if (onRowBatch && currentBatch.length > 0) {
      onRowBatch(currentBatch);
      currentBatch = [];
    }

    checkSignal(signal);

    return {
      rows: onRowBatch ? [] : rows,
      fields,
      affectedRows: 0,
      rowCount: rawValues.length,
      executionTimeMs: Date.now() - startTime,
      sql: text,
      ...(truncated ? { truncated: true } : {}),
      ...(limit !== undefined &&
        !truncated && {
          messages: [
            `Only the first ${limit.toLocaleString('en-US')} rows are shown, a limit of the server. ` +
              (limit < ES_MAX_PAGE_SIZE
                ? 'There may be more: add WHERE or STATS, or a LIMIT of up to 10,000.'
                : 'There may be more: add WHERE or STATS.')
          ]
        })
    };
  } catch (err) {
    throw handleQueryError(err, signal);
  }
}

export const elasticsearchAdapterQueryMixin: ElasticsearchAdapterQueryMixin = {
  async query<T = Record<string, unknown>>(
    this: ElasticsearchAdapter,
    text: string,
    params: unknown[] = [],
    database?: string,
    onRowBatch?: (rows: T[], set?: number) => void,
    onFields?: (fields: FieldInfo[]) => void,
    mode: 'sql' | 'dsl' | 'esql' = 'sql',
    targetIndex?: string,
    opts?: QueryExecOptions
  ): Promise<QueryResult<T>> {
    const controller = new AbortController();
    const queryId = opts?.queryId;
    const activeQueries = this.activeQueries;
    const untrackedControllers = this.untrackedControllers;
    if (activeQueries && untrackedControllers) {
      if (queryId) {
        activeQueries.set(queryId, controller);
      } else {
        untrackedControllers.add(controller);
      }
    }
    try {
      if (mode === 'esql') {
        return await queryEsql(
          this,
          text,
          params,
          database,
          onRowBatch,
          onFields,
          opts,
          controller.signal
        );
      }
      if (mode === 'dsl') {
        return await executeDsl(this, {
          text,
          targetIndex: targetIndex?.trim() || undefined,
          database: database || this.clusterName || 'elasticsearch',
          onRowBatch,
          onFields,
          opts,
          signal: controller.signal
        });
      }
      return await querySql(
        this,
        text,
        params,
        database,
        onRowBatch,
        onFields,
        opts,
        controller.signal
      );
    } finally {
      if (activeQueries && untrackedControllers) {
        if (queryId) {
          // Only this run's own registration: a newer run may have reused the id.
          if (activeQueries.get(queryId) === controller) activeQueries.delete(queryId);
        } else {
          untrackedControllers.delete(controller);
        }
      }
    }
  }
};
