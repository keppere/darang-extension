// ──────────────────────────────────────────────
// ElasticsearchAdapter — Query execution engine (query()).
// ──────────────────────────────────────────────

import type { estypes } from '@elastic/elasticsearch';
import type { QueryResult, FieldInfo } from '@shared/types/query.types';
import type { QueryExecOptions } from '@host/worker/dialect';
import type { ElasticsearchAdapter } from './ElasticsearchAdapter';
import {
  enrichEsError,
  isAggregation,
  isGenericBody,
  isSearchBody,
  type EsqlResponse
} from './ElasticsearchAdapter.core';
import { errorMessage } from '@shared/utils/errors';

export interface ElasticsearchAdapterQueryMixin {
  query<T = Record<string, unknown>>(
    text: string,
    params?: unknown[],
    database?: string,
    onRowBatch?: (rows: T[]) => void,
    onFields?: (fields: FieldInfo[]) => void,
    mode?: 'sql' | 'dsl' | 'esql',
    targetIndex?: string,
    opts?: QueryExecOptions
  ): Promise<QueryResult<T>>;
}

/** Elasticsearch refuses a page or a result window larger than this (`index.max_result_window`). */
const ES_MAX_PAGE_SIZE = 10_000;

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: string; message?: string };
  return (
    e.name === 'AbortError' ||
    e.name === 'RequestAbortedError' ||
    e.code === 'ECANCEL' ||
    // Exact driver wording only: a server error that merely contains "aborted" must stay an error.
    (typeof e.message === 'string' &&
      (e.message.includes('The operation was aborted') || e.message.includes('Request aborted')))
  );
}

function handleQueryError(err: unknown, signal?: AbortSignal): never {
  const tagged = (err as { code?: string } | null)?.code === 'ECANCEL';
  // A user cancel only: a driver or proxy "aborted" message without our signal stays an error.
  if (tagged || (signal?.aborted && isAbortError(err))) {
    if (tagged) throw err;
    const cancelErr = new Error('Query execution was cancelled');
    (cancelErr as { code?: string; cause?: unknown }).code = 'ECANCEL';
    (cancelErr as { code?: string; cause?: unknown }).cause = err;
    throw cancelErr;
  }
  if (signal?.aborted) {
    const cancelErr = new Error('Query execution was cancelled');
    (cancelErr as { code?: string; cause?: unknown }).code = 'ECANCEL';
    (cancelErr as { code?: string; cause?: unknown }).cause = err;
    throw cancelErr;
  }
  throw enrichEsError(err);
}

function checkSignal(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const cancelErr = new Error('Query execution was cancelled');
    (cancelErr as { code?: string }).code = 'ECANCEL';
    throw cancelErr;
  }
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

/**
 * Kibana Dev Tools' "console" syntax — `METHOD /path` on its own first line, followed
 * by the JSON body — is the format most Elasticsearch docs, blog posts, and Kibana
 * itself use for examples. Full DSL method support (see `executeDsl`) means any
 * method/path is legal here now — this just splits the optional request line from
 * the body; it no longer restricts which endpoints are reachable (that restriction
 * was deliberately removed; the risk check on each request is the safety net).
 *
 * The query string (if any) is split out into its own field rather than left on
 * `path` — real destructive calls are routinely written with one
 * (`_delete_by_query?conflicts=proceed`, `_bulk?refresh=true`), and leaving it
 * embedded in the path breaks both this file's own `_search` pattern matching AND
 * (more importantly) src/utils/dslRisk.ts's `assessDslRisk` in the renderer, whose
 * destructive-endpoint check is a plain `path.endsWith(...)` — that was a confirmed
 * safety-gate bypass in pre-commit review, not a hypothetical.
 *
 * NOTE: This request-line parsing logic is duplicated across the main/worker and renderer
 * process boundary and MUST stay strictly in sync across all three call sites:
 * 1. extensions/dialect-elasticsearch/worker/ElasticsearchAdapter.query.ts (this file: `parseConsoleRequestLine`)
 * 2. extensions/dialect-elasticsearch/renderer/dslConsole.ts (`DSL_REQUEST_LINE_REGEX`, `parseDslRequestLine`, `parseDslBlocks`)
 * 3. extensions/dialect-elasticsearch/renderer/dslRisk.ts (`parseRequestLine`, `assessDslRisk`)
 * If you touch this regex or splitting logic, update all three locations.
 */
function parseConsoleRequestLine(text: string): {
  method?: string;
  path?: string;
  querystring?: string;
  body: string;
} {
  const lines = text.split('\n');
  let startIdx = 0;
  while (
    startIdx < lines.length &&
    (lines[startIdx].trim().startsWith('#') ||
      lines[startIdx].trim().startsWith('//') ||
      lines[startIdx].trim() === '')
  ) {
    startIdx++;
  }
  if (startIdx >= lines.length) {
    return { body: text };
  }
  const firstLine = lines[startIdx].trim();
  const rest = lines.slice(startIdx + 1).join('\n');

  const requestLineMatch = firstLine.match(/^(GET|POST|PUT|DELETE|HEAD)\s+\/?(\S*)$/i);
  if (!requestLineMatch) {
    return { body: text };
  }

  const [rawPath, querystring] = requestLineMatch[2].replace(/\/+$/, '').split('?');
  return {
    method: requestLineMatch[1].toUpperCase(),
    path: rawPath,
    querystring: querystring || undefined,
    body: rest
  };
}

/** True for a path that resolves to `_search`, bare or index-scoped — the shape that
 *  can reuse `client.search()`'s typed handling (seq_no_primary_term, hit flattening)
 *  instead of the generic transport passthrough every other endpoint goes through.
 *  `path` must already have its query string stripped (parseConsoleRequestLine does
 *  this) or a `GET /orders/_search?size=10`-style call would fall through to the
 *  generic path and silently lose its concurrency tokens and hit flattening. */
function isSearchPath(path: string | undefined): { isSearch: boolean; index?: string } {
  if (path === undefined) return { isSearch: true }; // no request line = bare JSON = _search
  const clean = path.replace(/^\/+/, '').replace(/\/+$/, '');
  const m = clean.match(/^(?:([^/]+)\/)?_search$/i);
  return m ? { isSearch: true, index: m[1] || undefined } : { isSearch: false };
}

/**
 * Bare (no-index) forms of these actions are index-scoped in real Elasticsearch usage —
 * `_doc`, `_delete_by_query`, etc. always operate against one index — so when the
 * toolbar's target-index field is set and the user types one of these without an
 * explicit index prefix, prefixing it is what makes the field actually apply (before
 * this fix, it silently did nothing for any endpoint except `_search` — a real
 * correctness bug found in pre-commit review, where `targetIndex: orders` +
 * `POST _delete_by_query` would run cluster-wide instead of against `orders`).
 * `_bulk` is deliberately excluded: each line of a real bulk request names its own
 * `_index`, so auto-scoping it to one target index would be wrong, not helpful.
 */
const INDEX_SCOPED_BARE_ACTIONS = new Set([
  '_doc',
  '_create',
  '_update',
  '_delete_by_query',
  '_update_by_query',
  '_mapping',
  '_settings',
  '_count'
]);

function applyTargetIndexToPath(path: string, targetIndex: string | undefined): string {
  if (!targetIndex) return path;
  const firstSegment = path.split('/')[0];
  if (INDEX_SCOPED_BARE_ACTIONS.has(firstSegment)) {
    return `${targetIndex}/${path}`;
  }
  return path;
}

/** Flattens `_search`-shaped hits/aggregations into rows — unchanged from the
 *  original search-only implementation, just extracted so the generic endpoint
 *  path (buildRowsFromResponse) doesn't have to duplicate it. */
function rowsFromSearchResponse(res: unknown): Record<string, unknown>[] {
  const searchBody = isSearchBody(res) ? res : undefined;
  const rawHits = searchBody?.hits?.hits || [];
  const rows: Record<string, unknown>[] = [];
  const aggregations = searchBody?.aggregations;

  if (rawHits.length === 0 && aggregations && Object.keys(aggregations).length > 0) {
    for (const [aggName, aggVal] of Object.entries(aggregations)) {
      if (isAggregation(aggVal) && Array.isArray(aggVal.buckets)) {
        for (const bucket of aggVal.buckets) {
          rows.push({ aggregation: aggName, ...bucket });
        }
      } else if (isAggregation(aggVal)) {
        rows.push({ aggregation: aggName, ...aggVal });
      }
    }
    return rows;
  }

  for (const hit of rawHits) {
    const rowObj: Record<string, unknown> = { _id: hit._id, _index: hit._index };
    if (hit._routing !== undefined) rowObj._routing = hit._routing;
    if (hit._score !== undefined && hit._score !== null) rowObj._score = hit._score;
    if (hit._seq_no !== undefined) rowObj._seq_no = hit._seq_no;
    if (hit._primary_term !== undefined) rowObj._primary_term = hit._primary_term;

    if (hit._source && typeof hit._source === 'object') {
      for (const [k, v] of Object.entries(hit._source)) {
        rowObj[k in rowObj ? `_source.${k}` : k] = v;
      }
    } else if (hit.fields && typeof hit.fields === 'object') {
      for (const [k, v] of Object.entries(hit.fields)) {
        rowObj[k in rowObj ? `fields.${k}` : k] = v;
      }
    }
    rows.push(rowObj);
  }
  return rows;
}

/**
 * Every other Elasticsearch API has its own response shape — `_bulk` returns
 * `items[]`, `_cat/*?format=json` returns a bare array, `PUT`/`DELETE` against a
 * single resource returns one object (`{acknowledged: true}`, `{result: "deleted"}`),
 * `_mapping`/`_settings` GETs return one object keyed by index name. None of these
 * look like a `_search` response, so they need their own (much simpler) shaping:
 * an array becomes one row per element, a single object becomes exactly one row.
 */
function rowsFromGenericResponse(res: unknown): Record<string, unknown>[] {
  // A bulk response's items look like [{ index: {...} }, { delete: {...} }, ...] — one
  // action-keyed object per item. Any OTHER endpoint that happens to also return an
  // `items` array (a plugin, an ingest-pipeline simulation) won't have that shape, so
  // guard every assumption here rather than let a null item or a non-object `detail`
  // throw — a response we can't confidently interpret as a bulk result still needs to
  // render as *something* rather than crash the query.
  const items = isGenericBody(res) ? res.items : undefined;
  if (Array.isArray(items)) {
    return items.map((item: unknown) => {
      if (!item || typeof item !== 'object') return { value: item };
      const action = Object.keys(item)[0];
      const detail = action ? (item as Record<string, unknown>)[action] : undefined;
      return detail && typeof detail === 'object' && !Array.isArray(detail)
        ? { action, ...(detail as Record<string, unknown>) }
        : { action, value: detail };
    });
  }
  if (Array.isArray(res)) {
    return res.map((el: unknown) =>
      el && typeof el === 'object' ? (el as Record<string, unknown>) : { value: el }
    );
  }
  if (res && typeof res === 'object') {
    return [res as Record<string, unknown>];
  }
  return res === undefined || res === null ? [] : [{ value: res }];
}

function buildFieldsFromRows(
  rows: Record<string, unknown>[],
  orgTable: string,
  database: string
): FieldInfo[] {
  const fieldMap = new Map<string, string>();
  for (const r of rows) {
    for (const [k, v] of Object.entries(r)) {
      if (!fieldMap.has(k)) {
        if (v !== null && typeof v === 'object') {
          fieldMap.set(k, 'json');
        } else if (typeof v === 'number') {
          fieldMap.set(k, Number.isInteger(v) ? 'integer' : 'float');
        } else if (typeof v === 'boolean') {
          fieldMap.set(k, 'boolean');
        } else {
          fieldMap.set(k, 'text');
        }
      } else if (fieldMap.get(k) !== 'json' && v !== null && typeof v === 'object') {
        fieldMap.set(k, 'json');
      }
    }
  }
  return Array.from(fieldMap.entries()).map(([name, type]) => ({
    name,
    type,
    nullable: true,
    orgName: name,
    orgTable,
    database
  }));
}

/**
 * In DSL mode with `opts.readOnly === true`, only explicit read endpoints are allowed:
 * `_search`, `_count`, `_msearch`, `_mget`, `_mapping`, `_settings` (GET), `_cat/*`,
 * `_cluster/health`, `_field_caps`, `_validate/query`, `_explain`, `_analyze`.
 * Search-like endpoints allow GET and POST; the rest allow GET only.
 * Mutating endpoints and methods are refused with a clear error before any network call.
 * Path traversal (`..`), encoded slashes (`%2f`, `%5c`, `\`), and query-string tricks
 * (`/_search?pretty/../_bulk`) are rejected.
 */
export function assertReadOnlyDsl(
  method: string | undefined,
  path: string | undefined,
  querystring: string | undefined,
  rawPath?: string
): void {
  const checkRaw = (str: string | undefined, label: string) => {
    if (!str) return;
    if (/%2f/i.test(str)) {
      throw new Error(
        `Cannot execute mutating DSL operation in read-only mode: ${label} contains encoded slash (%2f)`
      );
    }
    if (/%5c/i.test(str) || /\\/.test(str)) {
      throw new Error(
        `Cannot execute mutating DSL operation in read-only mode: ${label} contains backslash or encoded backslash`
      );
    }
    if (/%3f/i.test(str)) {
      throw new Error(
        `Cannot execute mutating DSL operation in read-only mode: ${label} contains encoded question mark (%3f)`
      );
    }
  };

  checkRaw(rawPath, 'path');
  checkRaw(path, 'path');
  checkRaw(querystring, 'query string');

  let decodedPath = path || '';
  try {
    decodedPath = decodeURIComponent(decodedPath);
  } catch {
    throw new Error(
      'Cannot execute mutating DSL operation in read-only mode: invalid URI encoding in path'
    );
  }

  let decodedQuery = querystring || '';
  try {
    decodedQuery = decodeURIComponent(decodedQuery);
  } catch {
    throw new Error(
      'Cannot execute mutating DSL operation in read-only mode: invalid URI encoding in query string'
    );
  }

  if (
    decodedPath.includes('..') ||
    (path && path.includes('..')) ||
    (rawPath && rawPath.includes('..'))
  ) {
    throw new Error(
      'Cannot execute mutating DSL operation in read-only mode: path traversal ("..") is forbidden'
    );
  }
  if (decodedQuery.includes('..') || (querystring && querystring.includes('..'))) {
    throw new Error(
      'Cannot execute mutating DSL operation in read-only mode: path traversal ("..") is forbidden in query string'
    );
  }

  const normMethod = (method || 'GET').toUpperCase().trim();
  if (normMethod !== 'GET' && normMethod !== 'POST') {
    throw new Error(
      `Cannot execute mutating DSL operation in read-only mode (${normMethod} method is not allowed)`
    );
  }

  // Bare JSON body without request line is treated as bare _search
  if (path === undefined) {
    return;
  }

  const cleanPath = decodedPath.toLowerCase().replace(/^\/+/, '').replace(/\/+$/, '');
  const segments = cleanPath.split('/').filter(Boolean);
  if (segments.length === 0) {
    throw new Error(
      'Cannot execute mutating DSL operation in read-only mode: root path is not allowed'
    );
  }

  // _cat/* (GET only)
  if (segments[0] === '_cat' && segments.length >= 2) {
    if (normMethod !== 'GET') {
      throw new Error(
        `Cannot execute mutating DSL operation in read-only mode (${normMethod} is not allowed for _cat)`
      );
    }
    return;
  }

  // _cluster/health (GET only)
  if (segments[0] === '_cluster' && segments[1] === 'health') {
    if (normMethod !== 'GET') {
      throw new Error(
        `Cannot execute mutating DSL operation in read-only mode (${normMethod} is not allowed for _cluster/health)`
      );
    }
    return;
  }

  // `POST /idx/_doc/_search` is not a search: it indexes a document whose id is "_search". Any path
  // through the document write endpoints is refused whatever its last segment looks like.
  if (segments.some(seg => seg === '_doc' || seg === '_create' || seg === '_update')) {
    throw new Error(
      `Cannot execute mutating DSL operation in read-only mode: endpoint "${path}" is not allowed`
    );
  }

  const lastSegment = segments[segments.length - 1];

  // _settings (GET only)
  if (lastSegment === '_settings') {
    if (normMethod !== 'GET') {
      throw new Error(
        `Cannot execute mutating DSL operation in read-only mode (${normMethod} is not allowed for _settings)`
      );
    }
    return;
  }

  // _mapping (GET only)
  const mappingIdx = segments.indexOf('_mapping');
  if (mappingIdx !== -1) {
    if (mappingIdx === segments.length - 1 || segments[mappingIdx + 1] === 'field') {
      if (normMethod !== 'GET') {
        throw new Error(
          `Cannot execute mutating DSL operation in read-only mode (${normMethod} is not allowed for _mapping)`
        );
      }
      return;
    }
  }

  // _validate/query (GET or POST)
  if (
    segments.length >= 2 &&
    segments[segments.length - 2] === '_validate' &&
    lastSegment === 'query'
  ) {
    return;
  }

  // _explain (GET or POST, bare or <index>/_explain/<id>)
  if (
    (segments.length >= 2 && segments[segments.length - 2] === '_explain') ||
    lastSegment === '_explain'
  ) {
    return;
  }

  // Search-like endpoints: _search, _count, _msearch, _mget, _field_caps, _analyze (GET or POST)
  const searchLike = new Set(['_search', '_count', '_msearch', '_mget', '_field_caps', '_analyze']);
  if (searchLike.has(lastSegment)) {
    return;
  }

  throw new Error(
    `Cannot execute mutating DSL operation in read-only mode: endpoint "${path}" is not allowed`
  );
}

async function executeDsl<T>(
  adapter: ElasticsearchAdapter,
  text: string,
  targetIndex?: string,
  onRowBatch?: (rows: T[]) => void,
  onFields?: (fields: FieldInfo[]) => void,
  database?: string,
  opts?: QueryExecOptions,
  signal?: AbortSignal
): Promise<QueryResult<T>> {
  const startTime = Date.now();
  const client = adapter.requireClient();

  const isCapped = typeof opts?.maxRows === 'number' && opts.maxRows >= 0;
  const maxRows = isCapped ? opts!.maxRows! : undefined;

  const { method, path: rawPath, querystring, body: bodyText } = parseConsoleRequestLine(text);
  const path =
    rawPath !== undefined ? applyTargetIndexToPath(rawPath, targetIndex?.trim()) : rawPath;

  if (opts?.readOnly) {
    assertReadOnlyDsl(method, path, querystring, rawPath);
  }

  const { isSearch, index: pathIndex } = isSearchPath(path);
  const effectiveIndex = pathIndex || targetIndex?.trim() || undefined;
  const isBulk = path === '_bulk' || path?.endsWith('/_bulk');
  const trimmed = bodyText.trim();

  let body: Record<string, unknown> = {};
  if (!isBulk && trimmed) {
    // _bulk's body is newline-delimited JSON (one action/doc pair per line), not a
    // single JSON object — parsing it here would always fail, which is exactly the
    // bug pre-commit review found: _bulk was "supported" by the risk classifier but
    // could never actually execute. It's passed through as raw NDJSON text below instead.
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('DSL query/request body must be a JSON object');
      }
      body = parsed;
    } catch (err) {
      throw new Error(`Invalid JSON in DSL request body: ${errorMessage(err)}`);
    }
  }

  let res: unknown;
  try {
    if (isSearch) {
      // `_search` keeps the typed client method — it's what gives inline editing
      // (Phase 5) its `_seq_no`/`_primary_term` concurrency tokens by default.
      const searchParams: estypes.SearchRequest = { ...body, index: effectiveIndex };
      if (searchParams.seq_no_primary_term === undefined) {
        searchParams.seq_no_primary_term = true;
      }
      if (isCapped) {
        // One extra hit proves a cut, but a window above ES_MAX_PAGE_SIZE is refused (HTTP 400):
        // the hit total, counted exactly up to maxRows + 1, decides `truncated` in that case.
        const capSize = Math.min(maxRows! + 1, ES_MAX_PAGE_SIZE);
        searchParams.size =
          typeof searchParams.size === 'number' ? Math.min(searchParams.size, capSize) : capSize;
        if (searchParams.track_total_hits === undefined) {
          searchParams.track_total_hits = maxRows! + 1;
        }
      }
      res = await client.search(searchParams, { signal });
    } else {
      // Every other endpoint — full method/path support, per the plan's "Full DSL
      // method support" section. Destructive-verb confirmation happens in the
      // renderer (assessDslRisk / confirmDestructiveDslRun) before this ever runs;
      // this layer's job is just to execute what was already confirmed, not to
      // re-decide safety.
      const requestPath = '/' + (path || '').replace(/^\/+/, '');
      res = await client.transport.request(
        {
          method: method || 'GET',
          path: requestPath,
          querystring,
          ...(isBulk ? { bulkBody: trimmed || undefined } : { body: trimmed ? body : undefined })
        },
        { signal }
      );
    }
    checkSignal(signal);
  } catch (err) {
    throw handleQueryError(err, signal);
  }

  let rows = isSearch ? rowsFromSearchResponse(res) : rowsFromGenericResponse(res);
  let truncated = false;
  if (isCapped) {
    const total = (isSearchBody(res) ? res : undefined)?.hits?.total;
    const totalHits = typeof total === 'number' ? total : total?.value;
    if (rows.length > maxRows! || (isSearch && totalHits !== undefined && totalHits > maxRows!)) {
      truncated = true;
    }
    if (rows.length > maxRows!) rows = rows.slice(0, maxRows!);
  }

  // If effectiveIndex is not explicitly set (e.g. bare search DSL without an index in request line or toolbar),
  // infer the target index if all returned search hits originate from the same index. This enables
  // inline editing (buildEditabilityContext) for bare search queries.
  let inferredIndex: string | undefined;
  if (isSearch && rows.length > 0 && typeof rows[0]?._index === 'string') {
    const firstIndex = rows[0]._index as string;
    if (rows.every(r => r._index === firstIndex)) {
      inferredIndex = firstIndex;
    }
  }

  const effectiveOrInferredIndex = effectiveIndex || inferredIndex;
  const orgTable = effectiveOrInferredIndex || path || '';
  const fields = buildFieldsFromRows(
    rows,
    orgTable,
    database || adapter.clusterName || 'elasticsearch'
  );

  if (onFields) onFields(fields);

  if (onRowBatch) {
    let currentBatch: Record<string, unknown>[] = [];
    for (const row of rows) {
      currentBatch.push(row);
      if (currentBatch.length >= 100) {
        onRowBatch(currentBatch as T[]);
        currentBatch = [];
      }
    }
    if (currentBatch.length > 0) onRowBatch(currentBatch as T[]);
  }

  checkSignal(signal);

  return {
    rows: onRowBatch ? [] : (rows as T[]),
    fields,
    affectedRows: 0,
    rowCount: rows.length,
    executionTimeMs: Date.now() - startTime,
    sql: text,
    ...(truncated ? { truncated: true } : {})
  };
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

    const res = await client.transport.request<EsqlResponse>(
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
      { signal }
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
      ...(truncated ? { truncated: true } : {})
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
    onRowBatch?: (rows: T[]) => void,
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
        return await executeDsl(
          this,
          text,
          targetIndex,
          onRowBatch,
          onFields,
          database,
          opts,
          controller.signal
        );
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
