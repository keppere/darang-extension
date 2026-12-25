import type { HttpBody, HttpField, HttpPart } from '@ext/http/shared/collection.types';

export interface DataEntry {
  kind: 'data' | 'raw' | 'binary' | 'urlencode' | 'json';
  value: string;
}

export interface CurlBodyCounters {
  filePathsCleared: number;
  nextId: () => string;
}

function safeDecodePercent(text: string): string {
  return text.replace(/(?:%[0-9A-Fa-f]{2})+/g, run => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

function safeDecodeForm(text: string): string {
  try {
    return decodeURIComponent(text.replaceAll('+', ' '));
  } catch {
    return text;
  }
}

export function splitUrlQuery(
  rawUrl: string,
  nextId: (prefix: string) => string
): { url: string; params: HttpField[] } {
  const trimmed = rawUrl.trim();
  const normalized =
    /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) || trimmed.startsWith('{{')
      ? trimmed
      : `http://${trimmed}`;
  const queryIdx = normalized.indexOf('?');
  if (queryIdx === -1) return { url: normalized, params: [] };
  const hashIdx = normalized.indexOf('#', queryIdx);
  const query =
    hashIdx === -1 ? normalized.slice(queryIdx + 1) : normalized.slice(queryIdx + 1, hashIdx);
  const base = normalized.slice(0, queryIdx);
  const params: HttpField[] = [];
  if (query !== '') {
    for (const pair of query.split('&')) {
      if (pair === '') continue;
      const eq = pair.indexOf('=');
      params.push({
        id: nextId('param'),
        name: safeDecodePercent(eq === -1 ? pair : pair.slice(0, eq)),
        value: eq === -1 ? '' : safeDecodePercent(pair.slice(eq + 1))
      });
    }
  }
  return { url: base, params };
}

export function dataEntriesToFields(
  entries: readonly DataEntry[],
  counters: CurlBodyCounters
): HttpField[] {
  const fields: HttpField[] = [];
  for (const entry of entries) {
    if (entry.kind === 'urlencode') {
      if (entry.value.startsWith('@') || /^[^=]*@/.test(entry.value)) {
        counters.filePathsCleared++;
        continue;
      }
      const eq = entry.value.indexOf('=');
      fields.push({
        id: counters.nextId(),
        name: eq === -1 ? '' : safeDecodePercent(entry.value.slice(0, eq)),
        value: eq === -1 ? entry.value : entry.value.slice(eq + 1)
      });
      continue;
    }
    if (entry.kind !== 'raw' && entry.value.startsWith('@')) {
      counters.filePathsCleared++;
      continue;
    }
    for (const pair of entry.value.split('&')) {
      if (pair === '') continue;
      const eq = pair.indexOf('=');
      fields.push({
        id: counters.nextId(),
        name: safeDecodeForm(eq === -1 ? pair : pair.slice(0, eq)),
        value: eq === -1 ? '' : safeDecodeForm(pair.slice(eq + 1))
      });
    }
  }
  return fields;
}

export function parseCurlFormPart(
  raw: string,
  literal: boolean,
  counters: CurlBodyCounters
): HttpPart | undefined {
  const eq = raw.indexOf('=');
  if (eq === -1) return undefined;
  const name = raw.slice(0, eq);
  let rest = raw.slice(eq + 1);
  if (literal) {
    return { kind: 'text', id: counters.nextId(), name, value: rest };
  }
  let contentType: string | undefined;
  const typeMatch = /;type=([^;]+)/i.exec(rest);
  if (typeMatch) {
    contentType = typeMatch[1].trim();
    rest = rest.slice(0, typeMatch.index) + rest.slice(typeMatch.index + typeMatch[0].length);
  }
  rest = rest.replace(/;filename=[^;]*/i, '');
  if (rest.startsWith('@') || rest.startsWith('<')) {
    if (rest.length > 1) counters.filePathsCleared++;
    return {
      kind: 'file',
      id: counters.nextId(),
      name,
      path: '',
      ...(contentType ? { contentType } : {})
    };
  }
  return {
    kind: 'text',
    id: counters.nextId(),
    name,
    value: rest,
    ...(contentType ? { contentType } : {})
  };
}

export function buildCurlBody(
  useGet: boolean,
  parts: readonly HttpPart[],
  data: readonly DataEntry[],
  headers: readonly HttpField[],
  counters: CurlBodyCounters
): HttpBody | undefined {
  if (useGet) return undefined;
  if (parts.length > 0) return { kind: 'multipart', parts: [...parts] };
  if (data.length === 0) return undefined;

  const contentType = headers.find(h => h.name.toLowerCase() === 'content-type')?.value.trim();
  const hasJsonFlag = data.some(entry => entry.kind === 'json');
  const fileEntry = data.find(
    entry =>
      (entry.kind === 'data' || entry.kind === 'binary' || entry.kind === 'json') &&
      entry.value.startsWith('@')
  );
  if (fileEntry) {
    if (fileEntry.value.length > 1) counters.filePathsCleared++;
    const fileType = contentType || (hasJsonFlag ? 'application/json' : undefined);
    return { kind: 'file', path: '', ...(fileType ? { contentType: fileType } : {}) };
  }
  if (hasJsonFlag) {
    return { kind: 'json', text: data.map(entry => entry.value).join('') };
  }
  const lowerType = contentType?.toLowerCase() ?? '';
  const joined = data.map(entry => entry.value).join('&');
  if (lowerType.includes('application/json') || lowerType.includes('+json')) {
    return { kind: 'json', text: joined };
  }
  const allUrlEncode = data.every(entry => entry.kind === 'urlencode');
  const looksLikeForm =
    lowerType.includes('application/x-www-form-urlencoded') ||
    allUrlEncode ||
    (lowerType === '' &&
      !joined.trimStart().startsWith('{') &&
      !joined.trimStart().startsWith('[') &&
      joined.includes('='));
  if (looksLikeForm) {
    const fields = dataEntriesToFields(data, counters);
    if (fields.length === 0 && counters.filePathsCleared > 0) {
      return { kind: 'file', path: '' };
    }
    return { kind: 'form', fields };
  }
  return { kind: 'text', text: joined, ...(contentType ? { contentType } : {}) };
}
