import { utf8ByteLength } from '@shared/utils/utf8Size';
import type { HttpBody } from '@ext/http/shared/collection.types';
import { UNSAFE_KEYS } from './bounds';
import {
  isPlainObject,
  isRawNumber,
  neutralizeTemplateBraces,
  parseJsonExampleObjectOrArray,
  readOpenApiScalar
} from './openApiDocument';
import { buildFormBody, buildMultipartBody, firstMediaExample } from './openApiFormBody';
import { MAX_BODY_BYTES, serializeBoundedJson } from './openApiJson';
import {
  createDocBodyBudget,
  createSchemaCache,
  isDocBodyBudgetExhausted,
  MAX_DOC_BODY_BYTES,
  truncateNeutralizedUtf8,
  type OpenApiDocBodyBudget,
  type OpenApiSchemaCache
} from './openApiLimits';
import type { OpenApiRefResolver } from './openApiRefs';
import {
  primarySchemaType,
  resolveCompositeSchema,
  synthesizeSchemaValue,
  unwrapSchemaTarget
} from './openApiSchema';
import { explicitSchemaValue } from './openApiSchemaDefaults';
import { isValidMediaType } from './openApiSniff';

type MediaCategory = 'json' | 'form' | 'multipart' | 'text' | 'file';

interface SelectedMedia {
  category: MediaCategory;
  contentType: string;
  media: Record<string, unknown>;
}

function baseMediaType(raw: string): string {
  return raw.split(';')[0].trim().toLowerCase();
}

function classifyMedia(base: string): { category: MediaCategory; priority: number } {
  if (base === 'application/json') return { category: 'json', priority: 0 };
  if (base.endsWith('+json')) return { category: 'json', priority: 1 };
  if (base === 'application/x-www-form-urlencoded') return { category: 'form', priority: 2 };
  if (base === 'multipart/form-data') return { category: 'multipart', priority: 3 };
  if (base.startsWith('text/') || base === 'application/xml' || base.endsWith('+xml')) {
    return { category: 'text', priority: 4 };
  }
  return { category: 'file', priority: 5 };
}

function selectPreferredMedia(content: Record<string, unknown>): SelectedMedia | undefined {
  let best: (SelectedMedia & { priority: number }) | undefined;
  for (const key of Object.keys(content)) {
    if (UNSAFE_KEYS.has(key) || !Object.hasOwn(content, key)) continue;
    const rawMedia = content[key];
    if (!isPlainObject(rawMedia) || !isValidMediaType(key)) continue;
    const base = baseMediaType(key);
    if (base === '') continue;
    const { category, priority } = classifyMedia(base);
    if (!best || priority < best.priority) {
      best = { category, contentType: base, media: rawMedia, priority };
      if (priority === 0) break;
    }
  }
  return best;
}

function isStringSchema(
  rawSchema: unknown,
  resolver: OpenApiRefResolver,
  docBudget: OpenApiDocBodyBudget,
  cache: OpenApiSchemaCache
): boolean {
  if (rawSchema === undefined) return false;
  const schema = resolveCompositeSchema(rawSchema, resolver, docBudget, cache);
  return schema !== undefined && primarySchemaType(schema) === 'string';
}

function unwrapJsonStringExample(
  value: unknown,
  rawSchema: unknown,
  resolver: OpenApiRefResolver,
  docBudget: OpenApiDocBodyBudget,
  cache: OpenApiSchemaCache
): unknown {
  if (typeof value !== 'string') return value;
  if (isStringSchema(rawSchema, resolver, docBudget, cache)) return value;
  const parsed = parseJsonExampleObjectOrArray(value);
  return parsed !== undefined ? parsed : value;
}

function commitJsonBody(text: string, bytes: number, docBudget: OpenApiDocBodyBudget): HttpBody {
  if (docBudget.bytes > 0 && docBudget.bytes + bytes > MAX_DOC_BODY_BYTES) {
    docBudget.exhausted = true;
    docBudget.bodiesLeftEmpty++;
    return { kind: 'json', text: '{}' };
  }
  docBudget.bytes += bytes;
  return { kind: 'json', text };
}

function buildJsonBody(
  media: Record<string, unknown>,
  resolver: OpenApiRefResolver,
  cache: OpenApiSchemaCache,
  docBudget: OpenApiDocBodyBudget
): HttpBody {
  if (isDocBodyBudgetExhausted(docBudget)) {
    docBudget.bodiesLeftEmpty++;
    return { kind: 'json', text: '{}' };
  }
  const explicit = firstMediaExample(media, resolver);
  if (explicit.found) {
    const value = unwrapJsonStringExample(explicit.value, media.schema, resolver, docBudget, cache);
    const text = serializeBoundedJson(value);
    return commitJsonBody(text, utf8ByteLength(text), docBudget);
  }
  if (media.schema === undefined) return { kind: 'json', text: '{}' };

  const rawSchema = media.schema;
  if (isPlainObject(rawSchema)) {
    const directHit = cache.json.get(rawSchema);
    if (directHit) return commitJsonBody(directHit.text, directHit.bytes, docBudget);
  }
  const target = unwrapSchemaTarget(rawSchema, resolver);
  if (target) {
    const targetHit = cache.json.get(target.record);
    if (targetHit) return commitJsonBody(targetHit.text, targetHit.bytes, docBudget);
  }

  const synthesized = synthesizeSchemaValue(
    target?.record ?? rawSchema,
    resolver,
    docBudget,
    cache
  );
  const value = unwrapJsonStringExample(synthesized, media.schema, resolver, docBudget, cache);
  const text = serializeBoundedJson(value);
  const bytes = utf8ByteLength(text);
  if (!docBudget.exhausted) {
    const entry = { text, bytes };
    if (target) cache.json.set(target.record, entry);
    if (isPlainObject(rawSchema) && rawSchema !== target?.record) cache.json.set(rawSchema, entry);
  }
  return commitJsonBody(text, bytes, docBudget);
}

function buildTextBody(
  media: Record<string, unknown>,
  contentType: string,
  resolver: OpenApiRefResolver,
  cache: OpenApiSchemaCache,
  docBudget: OpenApiDocBodyBudget
): HttpBody {
  if (isDocBodyBudgetExhausted(docBudget)) {
    docBudget.bodiesLeftEmpty++;
    return { kind: 'text', text: '', contentType };
  }
  const schema =
    media.schema !== undefined
      ? resolveCompositeSchema(media.schema, resolver, docBudget, cache)
      : undefined;
  if (schema?.format === 'password') {
    return { kind: 'text', text: '', contentType };
  }

  let rawExample: unknown;
  const explicit = firstMediaExample(media, resolver);
  if (explicit.found) {
    rawExample = explicit.value;
  } else if (schema) {
    const schemaExplicit = explicitSchemaValue(schema);
    if (schemaExplicit.found) rawExample = schemaExplicit.value;
  }

  const isScalar =
    typeof rawExample === 'string' ||
    typeof rawExample === 'number' ||
    typeof rawExample === 'boolean' ||
    isRawNumber(rawExample);
  const maxBytes = Math.min(MAX_BODY_BYTES, Math.max(0, MAX_DOC_BODY_BYTES - docBudget.bytes));
  const text = isScalar
    ? truncateNeutralizedUtf8(readOpenApiScalar(rawExample), maxBytes, neutralizeTemplateBraces)
    : '';
  const bytes = utf8ByteLength(text);
  if (docBudget.bytes > 0 && docBudget.bytes + bytes > MAX_DOC_BODY_BYTES) {
    docBudget.exhausted = true;
    docBudget.bodiesLeftEmpty++;
    return { kind: 'text', text: '', contentType };
  }
  docBudget.bytes += bytes;
  return { kind: 'text', text, contentType };
}

export interface OpenApiBodyResult {
  body: HttpBody;
  contentTypeHeader?: string;
}

/** Converts an OpenAPI `requestBody` into a Darang `HttpBody` plus any `+json` Content-Type header. */
export function readOpenApiBodyWithHeader(
  rawRequestBody: unknown,
  resolver: OpenApiRefResolver,
  makeId: (prefix: string) => string,
  cache: OpenApiSchemaCache = createSchemaCache(),
  docBudget: OpenApiDocBodyBudget = createDocBodyBudget()
): OpenApiBodyResult | undefined {
  const resolved = resolver.resolveObject(rawRequestBody);
  if (!resolved || !isPlainObject(resolved.record.content)) return undefined;
  const selected = selectPreferredMedia(resolved.record.content);
  if (!selected) return undefined;

  switch (selected.category) {
    case 'json':
      return {
        body: buildJsonBody(selected.media, resolver, cache, docBudget),
        ...(selected.contentType !== 'application/json'
          ? { contentTypeHeader: selected.contentType }
          : {})
      };
    case 'form':
      return { body: buildFormBody(selected.media, resolver, makeId, cache, docBudget) };
    case 'multipart':
      return { body: buildMultipartBody(selected.media, resolver, makeId, cache, docBudget) };
    case 'text':
      return {
        body: buildTextBody(selected.media, selected.contentType, resolver, cache, docBudget)
      };
    case 'file':
      return {
        body: {
          kind: 'file',
          path: '',
          ...(selected.contentType !== '*/*' ? { contentType: selected.contentType } : {})
        }
      };
    default:
      return selected.category satisfies never;
  }
}

/** Converts an OpenAPI `requestBody` into a Darang `HttpBody` preferring JSON, form, multipart, text. */
export function readOpenApiBody(
  rawRequestBody: unknown,
  resolver: OpenApiRefResolver,
  makeId: (prefix: string) => string,
  cache: OpenApiSchemaCache = createSchemaCache(),
  docBudget: OpenApiDocBodyBudget = createDocBodyBudget()
): HttpBody | undefined {
  return readOpenApiBodyWithHeader(rawRequestBody, resolver, makeId, cache, docBudget)?.body;
}
