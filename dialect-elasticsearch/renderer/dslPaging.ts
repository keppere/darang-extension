import { isJsonObject, parseExactJson } from '@ext/dialect-elasticsearch/shared/exactJson';

/** `index.max_result_window`: the server refuses `from` + `size` beyond it, unless the index is set to more. */
const RESULT_WINDOW = 10_000;
const DEFAULT_SIZE = 10;

/** The search for the documents after the `loaded` ones, or undefined when there are none or paging cannot reach them. */
export function nextDslPage(query: string, loaded: number): string | undefined {
  const [, requestLine = '', text] = /^\s*((?:GET|POST)[^\n]*\n)?([\s\S]*)$/i.exec(query) ?? [];
  // A query string may have a `from` and `size` of its own.
  if (requestLine && !/_search\s*$/i.test(requestLine)) return undefined;
  let body: unknown;
  try {
    body = parseExactJson(text?.trim() || '{}');
  } catch {
    return undefined;
  }
  if (!isJsonObject(body)) return undefined;
  const size = typeof body.size === 'number' ? body.size : DEFAULT_SIZE;
  const from = (typeof body.from === 'number' ? body.from : 0) + loaded;
  if (size === 0 || loaded === 0 || loaded % size !== 0 || from + size > RESULT_WINDOW) {
    return undefined;
  }
  return `${requestLine}${JSON.stringify({ ...body, from, size }, null, 2)}`;
}
