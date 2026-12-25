import { formatJson } from './formatJson';
import { formatMarkup } from './formatMarkup';

export type BodyFormat = 'json' | 'xml' | 'html';

/** A larger body is shown as it came. */
export const MAX_FORMATTED_BYTES = 5 * 1024 * 1024;

/** What a text body can be formatted as: what its type says or, when that says nothing, what it begins with. */
export function bodyFormatOf(
  contentType: string | undefined,
  start: string
): BodyFormat | undefined {
  const type = (contentType ?? '').split(';')[0].trim().toLowerCase();
  if (/[/+]json$|\/(?:x-)?ndjson$|\/jsonl$/.test(type)) return 'json';
  if (type === 'text/html' || type === 'application/xhtml+xml') return 'html';
  if (/[/+]xml$/.test(type)) return 'xml';
  if (type !== '' && type !== 'text/plain' && type !== 'application/octet-stream') return undefined;
  const beginning = start.trimStart().slice(0, 100);
  if (/^(?:\{\s*["}]|\[)/.test(beginning)) return 'json';
  if (/^<(?:!doctype html|html)\b/i.test(beginning)) return 'html';
  return beginning.startsWith('<?xml') ? 'xml' : undefined;
}

export const formatBody = (text: string, format: BodyFormat): string | undefined =>
  format === 'json' ? formatJson(text) : formatMarkup(text, { isHtml: format === 'html' });
