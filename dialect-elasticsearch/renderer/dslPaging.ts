import {
  isSearchPath,
  parseConsoleRequest
} from '@ext/dialect-elasticsearch/shared/consoleRequest';
import { isJsonObject, parseExactJson } from '@ext/dialect-elasticsearch/shared/exactJson';

/** `index.max_result_window`: the server refuses `from` + `size` beyond it, unless the index is set to more. */
const RESULT_WINDOW = 10_000;
const DEFAULT_SIZE = 10;

const isCount = (value: unknown): value is number => Number.isInteger(value) && Number(value) >= 0;

/** The search for the documents after the `loaded` ones, or undefined when there are none or paging cannot reach them. */
export function nextDslPage(query: string, loaded: number): string | undefined {
  const { path, querystring, body: text, lineStart, bodyStart } = parseConsoleRequest(query);
  // A query string may have a `from` and `size` of its own.
  if (!isSearchPath(path) || querystring !== undefined) return undefined;
  let body: unknown;
  try {
    body = parseExactJson(text.trim() || '{}');
  } catch {
    return undefined;
  }
  // `search_after` is a paging of its own, and takes no `from`.
  if (!isJsonObject(body) || 'search_after' in body) return undefined;
  const { size = DEFAULT_SIZE, from: first = 0 } = body;
  if (!isCount(size) || !isCount(first)) return undefined;
  const from = first + loaded;
  if (size === 0 || loaded === 0 || loaded % size !== 0 || from + size > RESULT_WINDOW) {
    return undefined;
  }
  const requestLine = query.slice(lineStart, bodyStart);
  const page = JSON.stringify({ ...body, from, size }, null, 2);
  return requestLine ? `${requestLine}\n${page}` : page;
}
