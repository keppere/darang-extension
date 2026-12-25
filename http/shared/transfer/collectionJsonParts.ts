import { isRecord } from '@shared/utils/guards';
import type {
  HttpAuth,
  HttpBody,
  HttpDocs,
  HttpField,
  HttpPart
} from '@ext/http/shared/collection.types';
import { checkByteLimit, checkJsonDepth, MAX_IMPORT_DEPTH, sanitizeRecord } from './bounds';
import type { ImportedScript } from './importResult';
import { readDescription, readScalarText } from './textHelpers';
import { readSigningAuth } from './signingAuthJson';

export interface CollectionReadContext {
  nextId: number;
  scriptsCount: number;
  /** The saved replies of a request, by its id. */
  responses: Map<string, readonly unknown[]>;
  graphqlCount: number;
  filePathsCleared: number;
  fatalError?: string;
  unsupportedAuth: Map<string, number>;
  unsupportedBody: Map<string, number>;
  usedVarNames: Set<string>;
  collectionVarValues: Map<string, string>;
  pathVarFirst: Map<string, string>;
  pathVarByValue: Map<string, Map<string, string>>;
  pathVarNextSuffix: Map<string, number>;
  pathVars: Map<string, { value: string; description?: string }>;
}

const LANG_CONTENT_TYPES: Record<string, string> = {
  xml: 'application/xml',
  html: 'text/html',
  javascript: 'application/javascript',
  text: 'text/plain'
};

const AUTH_CODE_GRANTS = new Set([
  '',
  'authorization_code',
  'authorization-code',
  'authorization_code_with_pkce',
  'authorization-code-with-pkce'
]);

const CLIENT_CRED_GRANTS = new Set(['client_credentials', 'client-credentials']);

export const makeCollectionId = (ctx: CollectionReadContext, prefix: string): string =>
  `${prefix}_${ctx.nextId++}`;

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
      const key = readScalarText(entry.key);
      if (key !== '') map.set(key, readScalarText(entry.value));
    }
  } else if (isRecord(raw)) {
    for (const key of Object.keys(raw)) {
      if (Object.hasOwn(raw, key)) map.set(key, readScalarText(raw[key]));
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
      const rawGrant = (kv.get('grant_type') ?? '').trim();
      const lowerGrant = rawGrant.toLowerCase();
      if (!AUTH_CODE_GRANTS.has(lowerGrant) && !CLIENT_CRED_GRANTS.has(lowerGrant)) {
        bumpCount(ctx.unsupportedAuth, `oauth2 (${rawGrant})`);
        return { kind: 'unsupported', original: sanitizeRecord(value) };
      }
      const grant = CLIENT_CRED_GRANTS.has(lowerGrant)
        ? 'client-credentials'
        : 'authorization-code';
      const redirectUrl = (kv.get('redirect_uri') ?? '').trim();
      return {
        kind: 'oauth2',
        grant,
        authorizationUrl: kv.get('authUrl') ?? '',
        tokenUrl: kv.get('accessTokenUrl') ?? '',
        clientId: kv.get('clientId') ?? '',
        clientSecret: kv.get('clientSecret') ?? '',
        scope: kv.get('scope') ?? '',
        ...(kv.get('client_authentication') === 'body' ? { clientAuthentication: 'body' } : {}),
        ...(redirectUrl !== '' ? { redirectUrl } : {})
      };
    }
    default: {
      const signing = readSigningAuth(type, readAuthKv(value[type]));
      if (signing) return signing;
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
      name: readScalarText(entry.key ?? entry.name),
      value: readScalarText(entry.value),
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
    const listen = readScalarText(entry.listen) || 'script';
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
  const query = readScalarText(record.query);
  const operationName =
    typeof record.operationName === 'string' && record.operationName.trim() !== ''
      ? record.operationName
      : undefined;
  const basePayload: Record<string, unknown> = operationName ? { query, operationName } : { query };
  ctx.graphqlCount++;

  if (isRecord(record.variables)) {
    return {
      kind: 'json',
      text: JSON.stringify({ ...basePayload, variables: sanitizeRecord(record.variables) })
    };
  }
  const variablesText = typeof record.variables === 'string' ? record.variables.trim() : '';
  if (variablesText === '') return { kind: 'json', text: JSON.stringify(basePayload) };

  const sizeError = checkByteLimit(variablesText);
  if (sizeError) {
    ctx.fatalError = sizeError;
    return { kind: 'json', text: '' };
  }
  if (!checkJsonDepth(variablesText, MAX_IMPORT_DEPTH)) {
    ctx.fatalError = 'The GraphQL variables JSON is nested too deeply.';
    return { kind: 'json', text: '' };
  }
  try {
    const parsedVariables = JSON.parse(variablesText) as unknown;
    return {
      kind: 'json',
      text: JSON.stringify({ ...basePayload, variables: parsedVariables })
    };
  } catch {
    // Only fall back to raw interpolation when `variables` is templated non-JSON text.
    const opPart = operationName ? `,"operationName":${JSON.stringify(operationName)}` : '';
    return {
      kind: 'json',
      text: `{"query":${JSON.stringify(query)}${opPart},"variables":${variablesText}}`
    };
  }
}

function hasNonEmptySrc(src: unknown): boolean {
  if (typeof src === 'string') return src.trim() !== '';
  if (Array.isArray(src)) {
    return src.some(entry => typeof entry === 'string' && entry.trim() !== '');
  }
  return false;
}

function readRawBody(body: Record<string, unknown>, headers: readonly HttpField[]): HttpBody {
  const text = readScalarText(body.raw);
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
    headers
      .find(h => h.enabled !== false && h.name.trim().toLowerCase() === 'content-type')
      ?.value.toLowerCase() ?? '';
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
    const name = readScalarText(entry.key ?? entry.name);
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
        value: readScalarText(entry.value),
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
      const hasFilePath =
        typeof value.file === 'string'
          ? value.file.trim() !== ''
          : isRecord(value.file) && hasNonEmptySrc(value.file.src);
      if (hasFilePath) ctx.filePathsCleared++;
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
