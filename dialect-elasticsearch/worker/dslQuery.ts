import type { Client } from '@elastic/elasticsearch';
import type { FieldInfo, QueryResult } from '@shared/types/query.types';
import type { QueryExecOptions } from '@host/worker/dialect';
import { errorMessage } from '@shared/utils/errors';
import {
  isSearchPath,
  jsonLines,
  parseConsoleRequest,
  queryParameter,
  takesJsonLines,
  withQueryParameter
} from '@ext/dialect-elasticsearch/shared/consoleRequest';
import { assertReadOnlyDsl } from '@ext/dialect-elasticsearch/shared/dslReadOnlyGuard';
import { isJsonObject, parseExactJson } from '@ext/dialect-elasticsearch/shared/exactJson';
import type { ElasticsearchAdapter } from './ElasticsearchAdapter';
import { isSearchBody } from './ElasticsearchAdapter.core';
import { buildFieldsFromRows, responseSets, type ResponseSet } from './dslResults';
import { sortByKeywordInstead, type SearchSort } from './dslTextSort';
import { ES_MAX_PAGE_SIZE, checkSignal, handleQueryError } from './queryRun';

type Row = Record<string, unknown>;

export interface DslRun<T> {
  text: string;
  targetIndex: string | undefined;
  /** The name the fields of the result carry. */
  database: string;
  onRowBatch?: (rows: T[], set?: number) => void;
  onFields?: (fields: FieldInfo[]) => void;
  opts?: QueryExecOptions;
  signal?: AbortSignal;
}

/**
 * Endpoints that work on one index. Typed without one, they mean the index of the toolbar and not the whole cluster.
 * `_bulk` is not one of them: each of its lines may name its own index.
 */
const INDEX_ENDPOINTS: ReadonlySet<string> = new Set([
  '_doc',
  '_create',
  '_update',
  '_delete_by_query',
  '_update_by_query',
  '_mapping',
  '_settings',
  '_count'
]);

function inTargetIndex(path: string, targetIndex: string | undefined): string {
  if (!targetIndex) return path;
  const isScoped = /^_m?search$/i.test(path) || INDEX_ENDPOINTS.has(path.split('/')[0]);
  return isScoped ? `${targetIndex}/${path}` : path;
}

/** The body as an object, only to look into it: what is sent is the text, so numbers stay as typed. */
function readBody(text: string): Row | undefined {
  if (!text.trim()) return undefined;
  try {
    const body = parseExactJson(text);
    if (!isJsonObject(body)) throw new Error('DSL query/request body must be a JSON object');
    return body;
  } catch (err) {
    throw new Error(`Invalid JSON in DSL request body: ${errorMessage(err)}`, { cause: err });
  }
}

const JSON_HEADERS = { 'content-type': 'application/json', accept: 'application/json' };

interface Search extends SearchSort {
  method: string;
  path: string;
  index: string | undefined;
  /** The body as typed, until something in it has to change. */
  bodyText: string | undefined;
}

/** Adds what the grid needs to the query string, which leaves the body as typed: the versions that editing asks for, and the cap. */
function searchParameters(
  { querystring, body = {} }: SearchSort,
  maxRows: number | undefined
): string | undefined {
  const isSet = (name: string) => name in body || queryParameter(querystring, name) !== undefined;
  let all = querystring;
  if (!isSet('seq_no_primary_term')) all = withQueryParameter(all, 'seq_no_primary_term', 'true');
  if (maxRows === undefined) return all;
  // One extra hit proves a cut, but a window above ES_MAX_PAGE_SIZE is refused (HTTP 400): the total, counted
  // exactly up to maxRows + 1, decides `truncated` in that case.
  const cap = Math.min(maxRows + 1, ES_MAX_PAGE_SIZE);
  const size = queryParameter(querystring, 'size') ?? body.size ?? cap;
  // An empty size is for the server to refuse, and not a zero.
  if (size === '') return all;
  const asked = Number(size);
  all = withQueryParameter(all, 'size', String(Number.isNaN(asked) ? cap : Math.min(asked, cap)));
  if (isSet('track_total_hits')) return all;
  return withQueryParameter(all, 'track_total_hits', String(maxRows + 1));
}

async function runSearch(
  client: Client,
  search: Search,
  maxRows: number | undefined,
  signal: AbortSignal | undefined
): Promise<{ res: unknown; notes: string[] }> {
  const send = (sort: SearchSort, body: string | undefined) =>
    client.transport.request(
      {
        method: search.method,
        path: `/${search.path}`,
        querystring: searchParameters(sort, maxRows),
        body
      },
      { signal, ...(body !== undefined && { headers: JSON_HEADERS }) }
    );
  try {
    return { res: await send(search, search.bodyText), notes: [] };
  } catch (err) {
    const other = await sortByKeywordInstead(client, search.index, search, err, signal);
    if (!other) throw err;
    const { body } = other.search;
    const res = await send(other.search, body && JSON.stringify(body));
    return {
      res,
      notes: other.textFields.map(
        field => `Sorted by "${field}.keyword": Elasticsearch does not sort by a text field.`
      )
    };
  }
}

function hitTotal(res: unknown): number | undefined {
  const total = isSearchBody(res) ? res.hits?.total : undefined;
  return typeof total === 'number' ? total : total?.value;
}

/** The index all rows come from, so a search that names none can be edited too. */
function commonIndex(rows: readonly Row[]): string | undefined {
  const index = rows[0]?._index;
  return typeof index === 'string' && rows.every(row => row._index === index) ? index : undefined;
}

function inBatches(rows: readonly Row[], deliver: (batch: Row[]) => void): void {
  for (let at = 0; at < rows.length; at += 100) deliver(rows.slice(at, at + 100));
}

export async function executeDsl<T>(
  adapter: ElasticsearchAdapter,
  { text, targetIndex, database, onRowBatch, onFields, opts, signal }: DslRun<T>
): Promise<QueryResult<T>> {
  const startTime = Date.now();
  const client = adapter.requireClient();
  const maxRows = typeof opts?.maxRows === 'number' && opts.maxRows >= 0 ? opts.maxRows : undefined;

  const { method, path: typedPath, querystring, body: bodyText } = parseConsoleRequest(text);
  const path = inTargetIndex(typedPath ?? '_search', targetIndex);
  if (opts?.readOnly) {
    assertReadOnlyDsl(method ?? 'POST', path, querystring, typedPath);
  }

  const isSearch = isSearchPath(typedPath);
  const index = isSearch && path.includes('/') ? path.split('/')[0] : undefined;
  const isLines = takesJsonLines(path);
  const body = isLines ? undefined : readBody(bodyText);
  const sentBody = body && bodyText.trim();

  let res: unknown;
  let notes: string[] = [];
  try {
    if (isSearch) {
      const search = {
        method: method ?? 'POST',
        path,
        index,
        querystring,
        body,
        bodyText: sentBody
      };
      ({ res, notes } = await runSearch(client, search, maxRows, signal));
    } else {
      const lines = isLines ? jsonLines(bodyText) || undefined : undefined;
      res = await client.transport.request(
        {
          method: method ?? 'GET',
          path: `/${path}`,
          querystring,
          ...(isLines ? { bulkBody: lines } : { body: sentBody })
        },
        { signal, ...(sentBody !== undefined && { headers: JSON_HEADERS }) }
      );
    }
    checkSignal(signal);
  } catch (err) {
    throw handleQueryError(err, signal);
  }

  const [first, ...others] = responseSets(res, maxRows);
  const total = isSearch ? hitTotal(res) : undefined;
  const isCut = ({ rows, isDocuments }: ResponseSet, set: number): boolean => {
    if (maxRows === undefined) return false;
    if (rows.length > maxRows) return true;
    const mostRows = Math.min(maxRows, ES_MAX_PAGE_SIZE);
    return set === 0 && !!isDocuments && rows.length >= mostRows && (total ?? 0) > maxRows;
  };

  const toResult = (response: ResponseSet, set: number): QueryResult<T> => {
    const { rows: allRows, messages } = response;
    const rows = maxRows === undefined ? allRows : allRows.slice(0, maxRows);
    const from = commonIndex(rows);
    const table = set === 0 ? (index && decodeURIComponent(index)) || from || path : (from ?? '');
    const fields = buildFieldsFromRows(rows, table, database);
    if (set === 0) onFields?.(fields);
    if (onRowBatch) inBatches(rows, batch => onRowBatch(batch as T[], set));
    const shownMessages = set === 0 ? [...notes, ...messages] : messages;
    return {
      rows: onRowBatch ? [] : (rows as T[]),
      fields,
      affectedRows: 0,
      rowCount: rows.length,
      executionTimeMs: Date.now() - startTime,
      sql: text,
      ...(isCut(response, set) && { truncated: true }),
      ...(shownMessages.length > 0 && { messages: shownMessages })
    };
  };

  const result = toResult(first, 0);
  const additionalResults = others.map((other, at) => toResult(other, at + 1));
  checkSignal(signal);
  return {
    ...result,
    ...(additionalResults.length > 0 && { additionalResults })
  };
}
