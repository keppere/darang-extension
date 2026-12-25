import { isRecord } from '@shared/utils/guards';
import type {
  HttpAuth,
  HttpBody,
  HttpDocs,
  HttpField,
  HttpPart
} from '@ext/http/shared/collection.types';
import { parseBoundedJson, sanitizeRecord } from './bounds';
import type { ImportedScript } from './importResult';

export interface CollectionReadContext {
  nextId: number;
  scriptsCount: number;
  examplesCount: number;
  graphqlCount: number;
  filePathsCleared: number;
  unsupportedAuth: Map<string, number>;
  unsupportedBody: Map<string, number>;
  usedVarNames: Set<string>;
  collectionVarValues: Map<string, string>;
  pathVarFirst: Map<string, string>;
  pathVarByValue: Map<string, Map<string, string>>;
  pathVars: Map<string, { value: string; description?: string }>;
}

const LANG_CONTENT_TYPES: Record<string, string> = {
  xml: 'application/xml',
  html: 'text/html',
  javascript: 'application/javascript',
  text: 'text/plain'
};

export const makeCollectionId = (ctx: CollectionReadContext, prefix: string): string =>
  `${prefix}_${ctx.nextId++}`;

export const readJsonText = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
};

export function readDescription(value: unknown): string | undefined {
  if (typeof value === 'string') return value !== '' ? value : undefined;
  if (isRecord(value) && typeof value.content === 'string' && value.content !== '') {
    return value.content;
  }
  return undefined;
}

export const readDocs = (value: unknown): HttpDocs | undefined => {
  const markdown = readDescription(value);
  return markdown !== undefined ? { markdown } : undefined;
};

function bumpCount(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function readAuthKv(raw: unknown): Map<string, string> {
  const map = new Map<string, string>();
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!isRecord(entry)) continue;
      const key = readJsonText(entry.key);
      if (key !== '') map.set(key, readJsonText(entry.value));
    }
  } else if (isRecord(raw)) {
    for (const key of Object.keys(raw)) {
      if (Object.hasOwn(raw, key)) map.set(key, readJsonText(raw[key]));
    }
  }
  return map;
}

export function readV2Auth(
  value: unknown,
  ctx: CollectionReadContext,
  inheritWhenAbsent: boolean
): HttpAuth | undefined {
  if (value === undefined || value === null || !isRecord(value)) {
    return inheritWhenAbsent ? { kind: 'inherit' } : undefined;
  }
  const type = typeof value.type === 'string' ? value.type : '';
  switch (type) {
    case 'noauth':
      return { kind: 'none' };
    case 'basic': {
      const kv = readAuthKv(value.basic);
      return {
        kind: 'basic',
        username: kv.get('username') ?? '',
        password: kv.get('password') ?? ''
      };
    }
    case 'bearer': {
      const kv = readAuthKv(value.bearer);
      return { kind: 'bearer', token: kv.get('token') ?? '' };
    }
    case 'apikey': {
      const kv = readAuthKv(value.apikey);
      const placement = kv.get('in') === 'query' ? 'query' : 'header';
      return {
        kind: 'api-key',
        placement,
        name: kv.get('key') ?? '',
        value: kv.get('value') ?? ''
      };
    }
    case 'oauth2': {
      const kv = readAuthKv(value.oauth2);
      const rawGrant = kv.get('grant_type') ?? '';
      const grant = rawGrant === 'client_credentials' ? 'client-credentials' : 'authorization-code';
      return {
        kind: 'oauth2',
        grant,
        authorizationUrl: kv.get('authUrl') ?? '',
        tokenUrl: kv.get('accessTokenUrl') ?? '',
        clientId: kv.get('clientId') ?? '',
        clientSecret: kv.get('clientSecret') ?? '',
        scope: kv.get('scope') ?? ''
      };
    }
    default: {
      const name = type || 'unknown';
      bumpCount(ctx.unsupportedAuth, name);
      return { kind: 'unsupported', original: sanitizeRecord(value) };
    }
  }
}

export function readKvFields(
  raw: unknown,
  ctx: CollectionReadContext,
  prefix: string
): HttpField[] {
  if (!Array.isArray(raw)) return [];
  const fields: HttpField[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const description = readDescription(entry.description);
    fields.push({
      id: makeCollectionId(ctx, prefix),
      name: readJsonText(entry.key ?? entry.name),
      value: readJsonText(entry.value),
      ...(entry.disabled === true ? { enabled: false } : {}),
      ...(description !== undefined ? { description } : {})
    });
  }
  return fields;
}

export function readScripts(
  raw: unknown,
  ctx: CollectionReadContext
): ImportedScript[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const scripts: ImportedScript[] = [];
  for (const entry of raw) {
    if (!isRecord(entry) || !isRecord(entry.script)) continue;
    const listen = readJsonText(entry.listen) || 'script';
    const exec = entry.script.exec;
    const text = Array.isArray(exec)
      ? exec.filter((line): line is string => typeof line === 'string').join('\n')
      : typeof exec === 'string'
        ? exec
        : '';
    if (text.trim() === '') continue;
    scripts.push({ listen, text });
    ctx.scriptsCount++;
  }
  return scripts.length > 0 ? scripts : undefined;
}

function readGraphqlBody(raw: unknown, ctx: CollectionReadContext): HttpBody {
  const record = isRecord(raw) ? raw : {};
  const query = readJsonText(record.query);
  const variablesText = typeof record.variables === 'string' ? record.variables.trim() : '';
  ctx.graphqlCount++;
  if (variablesText === '') return { kind: 'json', text: JSON.stringify({ query }) };
  const parsed = parseBoundedJson(variablesText);
  if (parsed.ok) {
    return { kind: 'json', text: JSON.stringify({ query, variables: parsed.value }) };
  }
  return { kind: 'json', text: `{"query":${JSON.stringify(query)},"variables":${variablesText}}` };
}

function hasNonEmptySrc(src: unknown): boolean {
  if (typeof src === 'string') return src.trim() !== '';
  if (Array.isArray(src)) {
    return src.some(entry => typeof entry === 'string' && entry.trim() !== '');
  }
  return false;
}

function readRawBody(body: Record<string, unknown>, headers: readonly HttpField[]): HttpBody {
  const text = readJsonText(body.raw);
  const rawOptions =
    isRecord(body.options) && isRecord(body.options.raw) ? body.options.raw : undefined;
  const lang = typeof rawOptions?.language === 'string' ? rawOptions.language.toLowerCase() : '';
  const explicitContentType =
    typeof rawOptions?.contentType === 'string' && rawOptions.contentType !== ''
      ? rawOptions.contentType
      : undefined;

  if (lang === 'json') return { kind: 'json', text };
  if (explicitContentType) return { kind: 'text', text, contentType: explicitContentType };
  if (lang !== '' && Object.hasOwn(LANG_CONTENT_TYPES, lang)) {
    return { kind: 'text', text, contentType: LANG_CONTENT_TYPES[lang] };
  }
  const headerType =
    headers.find(h => h.name.toLowerCase() === 'content-type')?.value.toLowerCase() ?? '';
  if (headerType.includes('application/json') || headerType.includes('+json')) {
    return { kind: 'json', text };
  }
  return { kind: 'text', text };
}

function readFormDataParts(raw: unknown, ctx: CollectionReadContext): HttpPart[] {
  if (!Array.isArray(raw)) return [];
  const parts: HttpPart[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const id = makeCollectionId(ctx, 'part');
    const name = readJsonText(entry.key ?? entry.name);
    const contentType =
      typeof entry.contentType === 'string' && entry.contentType !== ''
        ? entry.contentType
        : undefined;
    const enabled = entry.disabled === true ? false : undefined;
    if (entry.type === 'file') {
      if (hasNonEmptySrc(entry.src)) ctx.filePathsCleared++;
      parts.push({
        kind: 'file',
        id,
        name,
        path: '',
        ...(contentType ? { contentType } : {}),
        ...(enabled === false ? { enabled: false } : {})
      });
    } else {
      parts.push({
        kind: 'text',
        id,
        name,
        value: readJsonText(entry.value),
        ...(contentType ? { contentType } : {}),
        ...(enabled === false ? { enabled: false } : {})
      });
    }
  }
  return parts;
}

export function readV2Body(
  value: unknown,
  headers: readonly HttpField[],
  ctx: CollectionReadContext
): HttpBody | undefined {
  if (!isRecord(value)) return undefined;
  const mode = typeof value.mode === 'string' ? value.mode : '';
  if (mode === '' || mode === 'none') return undefined;
  switch (mode) {
    case 'raw':
      return readRawBody(value, headers);
    case 'urlencoded':
      return { kind: 'form', fields: readKvFields(value.urlencoded, ctx, 'field') };
    case 'formdata':
      return { kind: 'multipart', parts: readFormDataParts(value.formdata, ctx) };
    case 'file': {
      const fileRecord = isRecord(value.file) ? value.file : undefined;
      if (fileRecord && hasNonEmptySrc(fileRecord.src)) ctx.filePathsCleared++;
      const fileOptions =
        isRecord(value.options) && isRecord(value.options.file) ? value.options.file : undefined;
      const contentType =
        typeof fileOptions?.contentType === 'string' && fileOptions.contentType !== ''
          ? fileOptions.contentType
          : undefined;
      return { kind: 'file', path: '', ...(contentType ? { contentType } : {}) };
    }
    case 'graphql':
      return readGraphqlBody(value.graphql, ctx);
    default:
      bumpCount(ctx.unsupportedBody, mode);
      return { kind: 'unsupported', original: sanitizeRecord(value) };
  }
}
