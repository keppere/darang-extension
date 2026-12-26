import { utf8ByteLength } from '@shared/utils/utf8Size';
import type { HttpBody, HttpField, HttpPart } from '@ext/http/shared/collection.types';
import { UNSAFE_KEYS } from './bounds';
import {
  isPlainObject,
  isRawNumber,
  neutralizeTemplateBraces,
  readOpenApiScalar
} from './openApiDocument';
import { MAX_BODY_BYTES, serializeBoundedJson } from './openApiJson';
import {
  isDocBodyBudgetExhausted,
  MAX_DOC_BODY_BYTES,
  MAX_DOC_BODY_PROPERTIES,
  truncateNeutralizedUtf8,
  type OpenApiDocBodyBudget,
  type OpenApiSchemaCache
} from './openApiLimits';
import type { OpenApiRefResolver } from './openApiRefs';
import {
  isPropertyReadOnly,
  resolveCompositeSchema,
  synthesizeSchemaValue,
  unwrapSchemaTarget
} from './openApiSchema';
import { isValidMediaType } from './openApiSniff';
import { safeDecodeForm } from './textHelpers';

const MAX_FORM_FIELDS = 500;
const MAX_BINARY_DEPTH = 8;

const remainingDocBytes = (budget: OpenApiDocBodyBudget): number =>
  Math.max(0, MAX_DOC_BODY_BYTES - budget.bytes);

function boundFormText(raw: string, docBudget: OpenApiDocBodyBudget): string {
  const maxBytes = Math.min(MAX_BODY_BYTES, remainingDocBytes(docBudget));
  return truncateNeutralizedUtf8(raw, maxBytes, neutralizeTemplateBraces);
}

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

function valueToFormText(value: unknown, docBudget: OpenApiDocBodyBudget): string {
  if (value === undefined || value === null) return '';
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    isRawNumber(value)
  ) {
    return boundFormText(readOpenApiScalar(value), docBudget);
  }
  const maxBytes = Math.min(MAX_BODY_BYTES, remainingDocBytes(docBudget));
  return boundFormText(serializeBoundedJson(value, maxBytes), docBudget);
}

function chargeFieldBytes(docBudget: OpenApiDocBodyBudget, ...parts: readonly string[]): boolean {
  let added = 0;
  for (const part of parts) added += utf8ByteLength(part);
  if (docBudget.bytes + added > MAX_DOC_BODY_BYTES) {
    docBudget.exhausted = true;
    return false;
  }
  docBudget.bytes += added;
  return true;
}

function isPasswordSchema(
  rawSchema: unknown,
  resolver: OpenApiRefResolver,
  docBudget: OpenApiDocBodyBudget,
  cache: OpenApiSchemaCache
): boolean {
  const schema = resolveCompositeSchema(rawSchema, resolver, docBudget, cache);
  return schema?.format === 'password';
}

function parseFormQueryString(
  raw: string,
  makeId: (prefix: string) => string,
  docBudget: OpenApiDocBodyBudget
): HttpField[] {
  const fields: HttpField[] = [];
  for (const segment of raw.split('&')) {
    if (fields.length >= MAX_FORM_FIELDS) break;
    if (segment === '') continue;
    if (isDocBodyBudgetExhausted(docBudget)) break;
    const eq = segment.indexOf('=');
    const name = boundFormText(
      safeDecodeForm(eq === -1 ? segment : segment.slice(0, eq)),
      docBudget
    );
    const value = eq === -1 ? '' : boundFormText(safeDecodeForm(segment.slice(eq + 1)), docBudget);
    if (!chargeFieldBytes(docBudget, name, value)) break;
    fields.push({ id: makeId('field'), name, value });
  }
  return fields;
}

function buildFormFieldsFromExample(
  example: Record<string, unknown>,
  makeId: (prefix: string) => string,
  docBudget: OpenApiDocBodyBudget
): HttpField[] {
  const fields: HttpField[] = [];
  for (const key of Object.keys(example)) {
    if (fields.length >= MAX_FORM_FIELDS) break;
    if (isDocBodyBudgetExhausted(docBudget)) break;
    if (UNSAFE_KEYS.has(key) || !Object.hasOwn(example, key)) continue;
    const name = boundFormText(key, docBudget);
    const value = valueToFormText(example[key], docBudget);
    if (!chargeFieldBytes(docBudget, name, value)) break;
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
      return {
        kind: 'form',
        fields: buildFormFieldsFromExample(explicit.value, makeId, docBudget)
      };
    }
  }

  const schema = resolveCompositeSchema(media.schema, resolver, docBudget, cache);
  const fields: HttpField[] = [];
  if (schema && isPlainObject(schema.properties)) {
    for (const key of Object.keys(schema.properties)) {
      if (fields.length >= MAX_FORM_FIELDS) break;
      if (isDocBodyBudgetExhausted(docBudget)) break;
      docBudget.properties++;
      if (UNSAFE_KEYS.has(key) || !Object.hasOwn(schema.properties, key)) continue;
      const rawProp = schema.properties[key];
      if (isPropertyReadOnly(rawProp, resolver)) continue;
      const propRes = unwrapSchemaTarget(rawProp, resolver);
      const val = isPasswordSchema(rawProp, resolver, docBudget, cache)
        ? ''
        : synthesizeSchemaValue(rawProp, resolver, docBudget, cache);
      const name = boundFormText(key, docBudget);
      const value = valueToFormText(val, docBudget);
      const rawDesc =
        propRes &&
        typeof propRes.record.description === 'string' &&
        propRes.record.description !== ''
          ? propRes.record.description
          : undefined;
      const desc = rawDesc !== undefined ? boundFormText(rawDesc, docBudget) : undefined;
      if (!chargeFieldBytes(docBudget, name, value, desc ?? '')) break;
      fields.push({
        id: makeId('field'),
        name,
        value,
        ...(desc !== undefined && desc !== '' ? { description: desc } : {})
      });
    }
  }
  return { kind: 'form', fields };
}

function safeMediaType(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (trimmed === '' || !isValidMediaType(trimmed)) return undefined;
  return neutralizeTemplateBraces(trimmed);
}

function isBinarySchema(
  initial: Record<string, unknown>,
  resolver: OpenApiRefResolver
): { isFile: boolean; contentType?: string } {
  let current: Record<string, unknown> | undefined = initial;
  const visited = new Set<object>();

  for (let depth = 0; depth < MAX_BINARY_DEPTH && current !== undefined; depth++) {
    const unwrapped = unwrapSchemaTarget(current, resolver);
    if (!unwrapped) return { isFile: false };
    current = unwrapped.record;
    if (visited.has(current)) return { isFile: false };
    visited.add(current);
    const mediaType = safeMediaType(current.contentMediaType);
    const encoding =
      typeof current.contentEncoding === 'string' && current.contentEncoding.trim() !== ''
        ? current.contentEncoding.trim()
        : undefined;
    if (current.format === 'binary' || mediaType !== undefined || encoding !== undefined) {
      return { isFile: true, contentType: mediaType };
    }
    if (current.items === undefined) return { isFile: false };
    current = unwrapSchemaTarget(current.items, resolver)?.record;
  }
  return { isFile: false };
}

function encodingContentType(media: Record<string, unknown>, propName: string): string | undefined {
  if (!isPlainObject(media.encoding) || !Object.hasOwn(media.encoding, propName)) return undefined;
  const entry = media.encoding[propName];
  if (!isPlainObject(entry)) return undefined;
  return safeMediaType(entry.contentType);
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
      if (isDocBodyBudgetExhausted(docBudget)) break;
      if (docBudget.properties >= MAX_DOC_BODY_PROPERTIES) {
        docBudget.exhausted = true;
        break;
      }
      docBudget.properties++;
      if (UNSAFE_KEYS.has(key) || !Object.hasOwn(schema.properties, key)) continue;
      const rawProp = schema.properties[key];
      if (isPropertyReadOnly(rawProp, resolver)) continue;
      const propRes = unwrapSchemaTarget(rawProp, resolver);
      const encCt = encodingContentType(media, key);
      const bin = propRes ? isBinarySchema(propRes.record, resolver) : { isFile: false };
      const name = boundFormText(key, docBudget);
      if (bin.isFile) {
        const ct = encCt ?? bin.contentType;
        if (!chargeFieldBytes(docBudget, name, ct ?? '')) break;
        parts.push({
          kind: 'file',
          id: makeId('part'),
          name,
          path: '',
          ...(ct !== undefined ? { contentType: ct } : {})
        });
      } else {
        const val = isPasswordSchema(rawProp, resolver, docBudget, cache)
          ? ''
          : exampleObj && Object.hasOwn(exampleObj, key)
            ? exampleObj[key]
            : synthesizeSchemaValue(rawProp, resolver, docBudget, cache);
        const value = valueToFormText(val, docBudget);
        if (!chargeFieldBytes(docBudget, name, value, encCt ?? '')) break;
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
      if (isDocBodyBudgetExhausted(docBudget)) break;
      if (UNSAFE_KEYS.has(key) || !Object.hasOwn(exampleObj, key)) continue;
      const encCt = encodingContentType(media, key);
      const name = boundFormText(key, docBudget);
      const value = valueToFormText(exampleObj[key], docBudget);
      if (!chargeFieldBytes(docBudget, name, value, encCt ?? '')) break;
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
