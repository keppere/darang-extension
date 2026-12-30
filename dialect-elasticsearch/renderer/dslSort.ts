import { isJsonObject, parseExactJson } from '@ext/dialect-elasticsearch/shared/exactJson';
import {
  parseConsoleRequest,
  withQueryParameter,
  type ConsoleRequest
} from '@ext/dialect-elasticsearch/shared/consoleRequest';

/**
 * Sets the sort of a search request, whatever it was sorted by. Its comments above the request line stay, those in the
 * body do not. A `text` column is sorted by its `keyword` subfield in the worker, which can ask for the mapping.
 */
export function modifyDslSort(dslText: string, colName: string, direction: 'ASC' | 'DESC'): string {
  const request = parseConsoleRequest(dslText);
  const body = request.body.trim() ? parseExactJson(request.body) : {};
  if (!isJsonObject(body)) throw new Error('DSL query body must be a JSON object');
  body.sort = [{ [colName]: { order: direction.toLowerCase() } }];

  const newBody = JSON.stringify(body, null, 2);
  if (request.method === undefined) return newBody;
  return `${withoutSortParameter(dslText, request)}\n${newBody}`;
}

/** The text up to the body. The server takes the `sort` of a query string before that of the body. */
function withoutSortParameter(
  text: string,
  { lineStart, bodyStart, querystring }: ConsoleRequest
): string {
  const line = text.slice(lineStart, bodyStart).trimEnd();
  const kept = withQueryParameter(querystring, 'sort', undefined);
  const newLine =
    querystring === undefined
      ? line
      : line.replace(`?${querystring}`, () => (kept === undefined ? '' : `?${kept}`));
  return text.slice(0, lineStart) + newLine;
}
