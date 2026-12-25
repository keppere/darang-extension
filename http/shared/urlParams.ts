import type { HttpField, HttpRequestTemplate } from './collection.types';
import { safeDecodePercent } from './transfer/textHelpers';
import { VARIABLE_REFERENCE } from './variables';

type UrlAndParams = Pick<HttpRequestTemplate, 'url' | 'params'>;

interface Pair {
  name: string;
  value: string;
}

/** The template with every reference blanked out, letter for letter: `?` and `&` in a variable's name cut nothing. */
const shapeOf = (template: string): string =>
  template.replace(VARIABLE_REFERENCE, reference => '_'.repeat(reference.length));

/** Changes the text around the references, and leaves these as they were typed. */
function mapText(template: string, change: (text: string) => string): string {
  let result = '';
  let position = 0;
  for (const match of template.matchAll(VARIABLE_REFERENCE)) {
    result += change(template.slice(position, match.index)) + match[0];
    position = match.index + match[0].length;
  }
  return result + change(template.slice(position));
}

const encode = (template: string, unsafe: RegExp): string =>
  mapText(template, text => text.replace(unsafe, encodeURIComponent));

/** Encoded only where the URL would read it as something else, so that it stays readable. */
const shownPair = ({ name, value }: Pair): string =>
  `${encode(name, /[&#+%=]/g)}=${encode(value, /[&#+%]/g)}`;

const isBlank = ({ name, value }: Pair): boolean => name === '' && value === '';
const isShown = (param: HttpField): boolean => param.enabled !== false && !isBlank(param);

/** A piece of a query as a name and a value, or `undefined` when these would not be sent the way it is written. */
function readPair(piece: string): Pair | undefined {
  const equals = shapeOf(piece).indexOf('=');
  if (equals === -1) return undefined;
  const pair = {
    name: mapText(piece.slice(0, equals), safeDecodePercent),
    value: mapText(piece.slice(equals + 1), safeDecodePercent)
  };
  return !isBlank(pair) && shownPair(pair) === piece ? pair : undefined;
}

interface UrlPieces {
  beforeQuery: string;
  query?: string;
  fragment: string;
}

/** Cuts a URL template at its `?` and `#`, and not at those inside a reference. */
export function cutUrl(url: string): UrlPieces {
  const shape = shapeOf(url);
  const hash = shape.indexOf('#');
  const end = hash === -1 ? url.length : hash;
  const mark = shape.slice(0, end).indexOf('?');
  return {
    beforeQuery: url.slice(0, mark === -1 ? end : mark),
    query: mark === -1 ? undefined : url.slice(mark + 1, end),
    fragment: url.slice(end)
  };
}

export function cutPairs(query: string): string[] {
  const shape = shapeOf(query);
  const pieces: string[] = [];
  let start = 0;
  for (let at = shape.indexOf('&'); at !== -1; at = shape.indexOf('&', start)) {
    pieces.push(query.slice(start, at));
    start = at + 1;
  }
  return [...pieces, query.slice(start)];
}

/**
 * Takes the pairs out of a URL that parameters can stand for. They are sent after the URL's own query, so what stays in
 * it is everything up to the last piece that has to be sent as it is written.
 */
function takePairs(url: string): { url: string; pairs: Pair[] } {
  const { beforeQuery, query, fragment } = cutUrl(url);
  if (query === undefined) return { url, pairs: [] };
  const pieces = cutPairs(query);
  const pairs: Pair[] = [];
  while (pieces.length > 0) {
    const pair = readPair(pieces[pieces.length - 1]);
    if (!pair) break;
    pairs.unshift(pair);
    pieces.pop();
  }
  const own = pieces.length === 0 ? '' : `?${pieces.join('&')}`;
  return { url: beforeQuery + own + fragment, pairs };
}

/** The URL with its parameters, as the URL field shows it. */
export function shownUrl({ url, params }: UrlAndParams): string {
  const pairs = params.filter(isShown).map(shownPair);
  if (pairs.length === 0) return url;
  const { beforeQuery, query, fragment } = cutUrl(url);
  const own = query === undefined || query === '' || query.endsWith('&') ? query : `${query}&`;
  return `${beforeQuery}?${own ?? ''}${pairs.join('&')}${fragment}`;
}

const isSamePair = (a: Pair, b: Pair): boolean => a.name === b.name && a.value === b.value;

function freeId(taken: Set<string>): string {
  let n = 1;
  while (taken.has(`url-${n}`)) n++;
  const id = `url-${n}`;
  taken.add(id);
  return id;
}

/** Fits the rows to `pairs`. A row keeps its id and its description, and rows the URL does not show stay in their place. */
function fitRows(rows: readonly HttpField[], pairs: readonly Pair[]): HttpField[] {
  const shown = rows.filter(isShown);
  let start = 0;
  while (start < shown.length && start < pairs.length && isSamePair(shown[start], pairs[start])) {
    start++;
  }
  let same = 0;
  const most = Math.min(shown.length, pairs.length) - start;
  while (
    same < most &&
    isSamePair(shown[shown.length - 1 - same], pairs[pairs.length - 1 - same])
  ) {
    same++;
  }
  const taken = new Set(rows.map(({ id }) => id));
  const changedRows = shown.length - same;
  const changedPairs = pairs.length - same;
  /** What becomes of each shown row, by its position. The last changed one also brings the new rows. */
  const next = shown.map((row, index): HttpField[] => {
    if (index < start || index >= changedRows) return [row];
    return index < changedPairs ? [{ ...row, ...pairs[index] }] : [];
  });
  const added = pairs
    .slice(Math.min(changedRows, changedPairs), changedPairs)
    .map((pair): HttpField => ({ id: freeId(taken), ...pair }));
  if (changedRows > 0) next[changedRows - 1].push(...added);

  const result: HttpField[] = changedRows === 0 ? [...added] : [];
  let position = 0;
  for (const row of rows) {
    if (isShown(row)) result.push(...next[position++]);
    else result.push(row);
  }
  return result;
}

/**
 * The URL and parameters that show as `text`. `before` is what the field had when the user went into it: while a pair is
 * half typed it is part of the URL, and must find its row again.
 */
export function readShownUrl(text: string, before: readonly HttpField[]): UrlAndParams {
  const { url, pairs } = takePairs(text);
  return { url, params: fitRows(before, pairs) };
}

/** The same request with every pair of its URL as a parameter, where that sends the same. */
export function withParamsApart<T extends UrlAndParams>(request: T): T {
  const { url, pairs } = takePairs(request.url);
  if (pairs.length === 0) return request;
  const taken = new Set(request.params.map(({ id }) => id));
  const rows = pairs.map((pair): HttpField => ({ id: freeId(taken), ...pair }));
  return { ...request, url, params: [...rows, ...request.params] };
}

/** What the URL has besides its parameters, for saying so beside the table of them. */
export const ownQueryOf = (url: string): string | undefined => cutUrl(url).query || undefined;
