/**
 * Rewrites or inserts the top-level `sort` key on an Elasticsearch Query DSL
 * request while preserving an optional leading `METHOD /path` request line.
 */
export function modifyDslSort(dslText: string, colName: string, direction: 'ASC' | 'DESC'): string {
  const firstNewline = dslText.indexOf('\n');
  const firstLine = (firstNewline === -1 ? dslText : dslText.slice(0, firstNewline)).trim();
  const hasRequestLine = /^(GET|POST|PUT|DELETE|HEAD)\s+\/?\S*$/i.test(firstLine);
  const requestLine = hasRequestLine ? firstLine : null;
  const bodyText = hasRequestLine ? dslText.slice(firstNewline + 1) : dslText;

  const trimmed = bodyText.trim();
  const body = trimmed ? JSON.parse(trimmed) : {};
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new Error('DSL query body must be a JSON object');
  }
  body.sort = [{ [colName]: { order: direction.toLowerCase() } }];
  const newBody = JSON.stringify(body, null, 2);
  return requestLine ? `${requestLine}\n${newBody}` : newBody;
}
