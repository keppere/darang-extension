import { utf8ByteLength } from '@shared/utils/utf8Size';
import type { HttpBody, HttpField, HttpPart } from '@ext/http/shared/collection.types';
import { UNSAFE_KEYS } from './bounds';
import {
  isPlainObject,
  isRawNumber,
  neutralizeTemplateBraces,
  readOpenApiScalar
} from './openApiDocument';
import { serializeBoundedJson } from './openApiJson';
import {
  isDocBodyBudgetExhausted,
  MAX_DOC_BODY_BYTES,
  MAX_DOC_BODY_PROPERTIES,
  type OpenApiDocBodyBudget,
  type OpenApiSchemaCache
} from './openApiLimits';
import type { OpenApiRefResolver } from './openApiRefs';
import { resolveCompositeSchema, synthesizeSchemaValue } from './openApiSchema';
import { safeDecodeForm } from './textHelpers';

const MAX_FORM_FIELDS = 500;
const MAX_BINARY_DEPTH = 8;

export function firstMediaExample(
  media: Record<string, unknown>,
  resolver: OpenApiRefResolver
): { found: true; value: unknown } | { found: false } {
  if (media.example !== undefined) return { found: true, value: media.example };
  if (isPlainObject(media.examples)) {
    for (const key of Object.keys(media.examples)) {
      if (UNSAFE_KEYS.has(key) || !Object.hasOwn(media.examples, key)) continue;
      const resolved = resolver.resolveObject(media.examples[key]);
      if (
        resolved &&
        Object.hasOwn(resolved.record, 'value') &&
        resolved.record.value !== undefined
      ) {
        return { found: true, value: resolved.record.value };
      }
    }
  }
  return { found: false };
}

function valueToFormText(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    isRawNumber(value)
  ) {
    return neutralizeTemplateBraces(readOpenApiScalar(value));
  }
  return neutralizeTemplateBraces(serializeBoundedJson(value));
}

function parseFormQueryString(
  raw: string,
  makeId: (prefix: string) => string,
  docBudget: OpenApiDocBodyBudget
): HttpField[] {
  const fields: HttpField[] = [];
  for (const segment of raw.split('&')) {
    if (segment === '' || fields.length >= MAX_FORM_FIELDS) continue;
    if (docBudget.bytes >= MAX_DOC_BODY_BYTES) {
      docBudget.exhausted = true;
      break;
    }
    const eq = segment.indexOf('=');
    const name = neutralizeTemplateBraces(
      safeDecodeForm(eq === -1 ? segment : segment.slice(0, eq))
    );
    const value = neutralizeTemplateBraces(eq === -1 ? '' : safeDecodeForm(segment.slice(eq + 1)));
    docBudget.bytes += utf8ByteLength(name) + utf8ByteLength(value);
    fields.push({ id: makeId('field'), name, value });
  }
  return fields;
}

/** Builds an `application/x-www-form-urlencoded` body from an example or schema properties. */
export function buildFormBody(
  media: Record<string, unknown>,
  resolver: OpenApiRefResolver,
  makeId: (prefix: string) => string,
  cache: OpenApiSchemaCache,
  docBudget: OpenApiDocBodyBudget
): HttpBody {
  if (isDocBodyBudgetExhausted(docBudget)) {
    docBudget.bodiesLeftEmpty++;
    return { kind: 'form', fields: [] };
  }
  const explicit = firstMediaExample(media, resolver);
  if (explicit.found) {
    if (typeof explicit.value === 'string') {
      return { kind: 'form', fields: parseFormQueryString(explicit.value, makeId, docBudget) };
    }
    if (isPlainObject(explicit.value)) {
      const fields: HttpField[] = [];
      for (const key of Object.keys(explicit.value)) {
        if (fields.length >= MAX_FORM_FIELDS) break;
        if (docBudget.bytes >= MAX_DOC_BODY_BYTES) {
          docBudget.exhausted = true;
          break;
        }
        if (UNSAFE_KEYS.has(key) || !Object.hasOwn(explicit.value, key)) continue;
        const name = neutralizeTemplateBraces(key);
        const value = valueToFormText(explicit.value[key]);
        docBudget.bytes += utf8ByteLength(name) + utf8ByteLength(value);
        fields.push({ id: makeId('field'), name, value });
      }
      return { kind: 'form', fields };
    }
  }

  const schema = resolveCompositeSchema(media.schema, resolver, docBudget, cache);
  const fields: HttpField[] = [];
  if (schema && isPlainObject(schema.properties)) {
    for (const key of Object.keys(schema.properties)) {
      if (fields.length >= MAX_FORM_FIELDS) break;
      if (
        docBudget.properties >= MAX_DOC_BODY_PROPERTIES ||
        docBudget.bytes >= MAX_DOC_BODY_BYTES
      ) {
        docBudget.exhausted = true;
        break;
      }
      docBudget.properties++;
      if (UNSAFE_KEYS.has(key) || !Object.hasOwn(schema.properties, key)) continue;
      const rawProp = schema.properties[key];
      const propRes = resolver.resolveObject(rawProp);
      if (
        (isPlainObject(rawProp) && rawProp.readOnly === true) ||
        propRes?.record.readOnly === true
      ) {
        continue;
      }
      const val = synthesizeSchemaValue(rawProp, resolver, docBudget, cache);
      const desc =
        propRes &&
        typeof propRes.record.description === 'string' &&
        propRes.record.description !== ''
          ? propRes.record.description
          : undefined;
      const name = neutralizeTemplateBraces(key);
      const value = valueToFormText(val);
      docBudget.bytes += utf8ByteLength(name) + utf8ByteLength(value);
      fields.push({
        id: makeId('field'),
        name,
        value,
        ...(desc !== undefined ? { description: desc } : {})
      });
    }
  }
  return { kind: 'form', fields };
}

function isBinarySchema(
  initial: Record<string, unknown>,
  resolver: OpenApiRefResolver
): { isFile: boolean; contentType?: string } {
  let current: Record<string, unknown> | undefined = initial;
  const visited = new Set<object>();

  for (let depth = 0; depth < MAX_BINARY_DEPTH && current !== undefined; depth++) {
    if (visited.has(current)) return { isFile: false };
    visited.add(current);
    const format = current.format;
    const mediaType =
      typeof current.contentMediaType === 'string' && current.contentMediaType.trim() !== ''
        ? current.contentMediaType.trim()
        : undefined;
    const encoding =
      typeof current.contentEncoding === 'string' && current.contentEncoding.trim() !== ''
        ? current.contentEncoding.trim()
        : undefined;
    if (
      format === 'binary' ||
      format === 'byte' ||
      mediaType !== undefined ||
      encoding !== undefined
    ) {
      return { isFile: true, contentType: mediaType };
    }
    if (current.items === undefined) return { isFile: false };
    current = resolver.resolveObject(current.items)?.record;
  }
  return { isFile: false };
}

function encodingContentType(media: Record<string, unknown>, propName: string): string | undefined {
  if (!isPlainObject(media.encoding) || !Object.hasOwn(media.encoding, propName)) return undefined;
  const entry = media.encoding[propName];
  if (!isPlainObject(entry) || typeof entry.contentType !== 'string') return undefined;
  const trimmed = entry.contentType.trim();
  return trimmed !== '' ? trimmed : undefined;
}

/** Builds a `multipart/form-data` body, mapping binary properties to empty-path file parts. */
export function buildMultipartBody(
  media: Record<string, unknown>,
  resolver: OpenApiRefResolver,
  makeId: (prefix: string) => string,
  cache: OpenApiSchemaCache,
  docBudget: OpenApiDocBodyBudget
): HttpBody {
  if (isDocBodyBudgetExhausted(docBudget)) {
    docBudget.bodiesLeftEmpty++;
    return { kind: 'multipart', parts: [] };
  }
  const explicit = firstMediaExample(media, resolver);
  const exampleObj = explicit.found && isPlainObject(explicit.value) ? explicit.value : undefined;
  const schema = resolveCompositeSchema(media.schema, resolver, docBudget, cache);
  const parts: HttpPart[] = [];

  if (schema && isPlainObject(schema.properties)) {
    for (const key of Object.keys(schema.properties)) {
      if (parts.length >= MAX_FORM_FIELDS) break;
      if (
        docBudget.properties >= MAX_DOC_BODY_PROPERTIES ||
        docBudget.bytes >= MAX_DOC_BODY_BYTES
      ) {
        docBudget.exhausted = true;
        break;
      }
      docBudget.properties++;
      if (UNSAFE_KEYS.has(key) || !Object.hasOwn(schema.properties, key)) continue;
      const rawProp = schema.properties[key];
      const propRes = resolver.resolveObject(rawProp);
      if (
        (isPlainObject(rawProp) && rawProp.readOnly === true) ||
        propRes?.record.readOnly === true
      ) {
        continue;
      }
      const encCt = encodingContentType(media, key);
      const bin = propRes ? isBinarySchema(propRes.record, resolver) : { isFile: false };
      if (bin.isFile) {
        const ct = encCt ?? bin.contentType;
        parts.push({
          kind: 'file',
          id: makeId('part'),
          name: neutralizeTemplateBraces(key),
          path: '',
          ...(ct !== undefined ? { contentType: ct } : {})
        });
      } else {
        const val =
          exampleObj && Object.hasOwn(exampleObj, key)
            ? exampleObj[key]
            : synthesizeSchemaValue(rawProp, resolver, docBudget, cache);
        const name = neutralizeTemplateBraces(key);
        const value = valueToFormText(val);
        docBudget.bytes += utf8ByteLength(name) + utf8ByteLength(value);
        parts.push({
          kind: 'text',
          id: makeId('part'),
          name,
          value,
          ...(encCt !== undefined ? { contentType: encCt } : {})
        });
      }
    }
    return { kind: 'multipart', parts };
  }

  if (exampleObj) {
    for (const key of Object.keys(exampleObj)) {
      if (parts.length >= MAX_FORM_FIELDS) break;
      if (docBudget.bytes >= MAX_DOC_BODY_BYTES) {
        docBudget.exhausted = true;
        break;
      }
      if (UNSAFE_KEYS.has(key) || !Object.hasOwn(exampleObj, key)) continue;
      const encCt = encodingContentType(media, key);
      const name = neutralizeTemplateBraces(key);
      const value = valueToFormText(exampleObj[key]);
      docBudget.bytes += utf8ByteLength(name) + utf8ByteLength(value);
      parts.push({
        kind: 'text',
        id: makeId('part'),
        name,
        value,
        ...(encCt !== undefined ? { contentType: encCt } : {})
      });
    }
  }
  return { kind: 'multipart', parts };
}
