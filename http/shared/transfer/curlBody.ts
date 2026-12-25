import type { HttpBody, HttpField, HttpPart } from '@ext/http/shared/collection.types';
import { safeDecodeForm, safeDecodePercent, splitUrlQueryAndFragment } from './textHelpers';

export interface DataEntry {
  kind: 'data' | 'raw' | 'binary' | 'urlencode' | 'json';
  value: string;
}

export interface CurlBodyCounters {
  filePathsCleared: number;
  nextId: () => string;
}

export interface BuiltCurlBody {
  body?: HttpBody;
  dataDropped: number;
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
  const { beforeQuery, query, fragment } = splitUrlQueryAndFragment(normalized);
  if (query === undefined) return { url: normalized, params: [] };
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
  return { url: `${beforeQuery}${fragment}`, params };
}

/** Parses one `--url-query` argument into a query parameter; clears `@file` references safely. */
export function parseUrlQueryEntry(raw: string, counters: CurlBodyCounters): HttpField | undefined {
  if (raw.startsWith('+')) {
    const rest = raw.slice(1);
    const eq = rest.indexOf('=');
    return {
      id: counters.nextId(),
      name: safeDecodePercent(eq === -1 ? rest : rest.slice(0, eq)),
      value: eq === -1 ? '' : safeDecodePercent(rest.slice(eq + 1))
    };
  }
  if (raw.startsWith('@') || /^[^=]*@/.test(raw)) {
    counters.filePathsCleared++;
    return undefined;
  }
  const eq = raw.indexOf('=');
  return {
    id: counters.nextId(),
    name: eq === -1 ? raw : safeDecodePercent(raw.slice(0, eq)),
    value: eq === -1 ? '' : raw.slice(eq + 1)
  };
}

function isFileDataEntry(entry: DataEntry): boolean {
  if (entry.kind === 'urlencode') {
    return entry.value.startsWith('@') || /^[^=]*@/.test(entry.value);
  }
  return entry.kind !== 'raw' && entry.value.startsWith('@');
}

function hasNonEmptyFilePath(entry: DataEntry): boolean {
  if (entry.kind === 'urlencode') {
    const at = entry.value.indexOf('@');
    return at !== -1 && entry.value.length > at + 1;
  }
  return entry.value.startsWith('@') && entry.value.length > 1;
}

export function dataEntriesToFields(
  entries: readonly DataEntry[],
  counters: CurlBodyCounters
): HttpField[] {
  const fields: HttpField[] = [];
  for (const entry of entries) {
    if (entry.kind === 'urlencode') {
      if (isFileDataEntry(entry)) {
        if (hasNonEmptyFilePath(entry)) counters.filePathsCleared++;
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
    if (isFileDataEntry(entry)) {
      if (hasNonEmptyFilePath(entry)) counters.filePathsCleared++;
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
): BuiltCurlBody {
  if (useGet) return { dataDropped: 0 };
  if (parts.length > 0) {
    for (const entry of data) {
      if (isFileDataEntry(entry) && hasNonEmptyFilePath(entry)) counters.filePathsCleared++;
    }
    return { body: { kind: 'multipart', parts: [...parts] }, dataDropped: data.length };
  }
  if (data.length === 0) return { dataDropped: 0 };

  const contentType = headers.find(h => h.name.toLowerCase() === 'content-type')?.value.trim();
  const hasJsonFlag = data.some(entry => entry.kind === 'json');
  const rawFileEntries = data.filter(
    entry =>
      (entry.kind === 'data' || entry.kind === 'binary' || entry.kind === 'json') &&
      entry.value.startsWith('@')
  );
  if (rawFileEntries.length > 0) {
    let nonFileCount = 0;
    for (const entry of data) {
      if (isFileDataEntry(entry)) {
        if (hasNonEmptyFilePath(entry)) counters.filePathsCleared++;
      } else {
        nonFileCount++;
      }
    }
    const fileType = contentType || (hasJsonFlag ? 'application/json' : undefined);
    return {
      body: { kind: 'file', path: '', ...(fileType ? { contentType: fileType } : {}) },
      dataDropped: nonFileCount
    };
  }
  if (hasJsonFlag) {
    return {
      body: { kind: 'json', text: data.map(entry => entry.value).join('') },
      dataDropped: 0
    };
  }
  const lowerType = contentType?.toLowerCase() ?? '';
  const joined = data.map(entry => entry.value).join('&');
  if (lowerType.includes('application/json') || lowerType.includes('+json')) {
    return { body: { kind: 'json', text: joined }, dataDropped: 0 };
  }
  const allUrlEncode = data.every(entry => entry.kind === 'urlencode');
  const trimmedStart = joined.trimStart();
  const looksLikeForm =
    lowerType.includes('application/x-www-form-urlencoded') ||
    allUrlEncode ||
    (lowerType === '' &&
      !trimmedStart.startsWith('{') &&
      !trimmedStart.startsWith('[') &&
      !trimmedStart.startsWith('<') &&
      joined.includes('='));
  if (looksLikeForm) {
    const before = counters.filePathsCleared;
    const fields = dataEntriesToFields(data, counters);
    const clearedHere = counters.filePathsCleared - before;
    if (fields.length === 0 && clearedHere > 0) {
      return { body: { kind: 'file', path: '' }, dataDropped: 0 };
    }
    return { body: { kind: 'form', fields }, dataDropped: 0 };
  }
  return {
    body: { kind: 'text', text: joined, ...(contentType ? { contentType } : {}) },
    dataDropped: 0
  };
}
