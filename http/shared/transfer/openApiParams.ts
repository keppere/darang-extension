import type { HttpField } from '@ext/http/shared/collection.types';
import { UNSAFE_KEYS } from './bounds';
import { isPlainObject, neutralizeTemplateBraces, readOpenApiScalar } from './openApiDocument';
import { MAX_REQUEST_FIELDS } from './openApiLimits';
import type { OpenApiRefResolver } from './openApiRefs';
import { buildOpenApiPathUrl, type PathParamValue } from './openApiServers';

export { buildOpenApiPathUrl, type PathParamValue };

const IGNORED_HEADERS: ReadonlySet<string> = new Set(['accept', 'content-type', 'authorization']);
const MAX_PARAM_EXPANSIONS = 100;
const MAX_PARAM_VISITS = 500;
const MAX_DEEP_OBJECT_DEPTH = 10;
const MAX_PARAM_SCHEMA_DEPTH = 6;

export interface ReadParametersResult {
  pathParams: Map<string, PathParamValue>;
  queryFields: HttpField[];
  headerFields: HttpField[];
  cookieCount: number;
  /** Left out because the request had `maxFields` already. */
  skippedCount: number;
}

function firstExampleValue(examples: unknown, resolver: OpenApiRefResolver): unknown {
  if (!isPlainObject(examples)) return undefined;
  for (const key of Object.keys(examples)) {
    if (UNSAFE_KEYS.has(key) || !Object.hasOwn(examples, key)) continue;
    const resolved = resolver.resolveObject(examples[key]);
    if (
      resolved &&
      Object.hasOwn(resolved.record, 'value') &&
      resolved.record.value !== undefined
    ) {
      return resolved.record.value;
    }
  }
  return undefined;
}

interface ParamVisitBudget {
  remaining: number;
}

function extractSchemaExample(
  rawSchema: unknown,
  resolver: OpenApiRefResolver,
  allowObjectProps: boolean,
  depth = 0,
  active: Set<object> = new Set(),
  budget: ParamVisitBudget = { remaining: MAX_PARAM_VISITS }
): unknown {
  if (depth >= MAX_PARAM_SCHEMA_DEPTH || budget.remaining <= 0) return undefined;
  budget.remaining--;
  const resolved = resolver.resolveObject(rawSchema);
  if (!resolved) return undefined;
  const schema = resolved.record;
  if (active.has(schema)) return undefined;

  if (schema.format === 'password') return '';
  if (schema.example !== undefined) return schema.example;
  if (
    Array.isArray(schema.examples) &&
    schema.examples.length > 0 &&
    schema.examples[0] !== undefined
  ) {
    return schema.examples[0];
  }
  if (schema.default !== undefined) return schema.default;
  if (schema.const !== undefined) return schema.const;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0];

  active.add(schema);
  try {
    if (Array.isArray(schema.allOf)) {
      if (allowObjectProps) {
        const merged: Record<string, unknown> = {};
        let mergedCount = 0;
        for (const branch of schema.allOf) {
          if (mergedCount >= MAX_PARAM_EXPANSIONS || budget.remaining <= 0) break;
          const val = extractSchemaExample(branch, resolver, true, depth + 1, active, budget);
          if (isPlainObject(val)) {
            for (const key of Object.keys(val)) {
              if (mergedCount >= MAX_PARAM_EXPANSIONS) break;
              if (UNSAFE_KEYS.has(key) || !Object.hasOwn(val, key)) continue;
              if (!Object.hasOwn(merged, key)) mergedCount++;
              merged[key] = val[key];
            }
          } else if (val !== undefined && mergedCount === 0) {
            return val;
          }
        }
        if (mergedCount > 0) return merged;
      } else {
        for (const branch of schema.allOf) {
          if (budget.remaining <= 0) break;
          const val = extractSchemaExample(branch, resolver, false, depth + 1, active, budget);
          if (val !== undefined) return val;
        }
      }
    }
    const alts = Array.isArray(schema.oneOf)
      ? schema.oneOf
      : Array.isArray(schema.anyOf)
        ? schema.anyOf
        : undefined;
    if (alts) {
      for (const alt of alts) {
        if (budget.remaining <= 0) break;
        const val = extractSchemaExample(
          alt,
          resolver,
          allowObjectProps,
          depth + 1,
          active,
          budget
        );
        if (val !== undefined) return val;
      }
    }
    if (schema.items !== undefined) {
      const itemVal = extractSchemaExample(
        schema.items,
        resolver,
        false,
        depth + 1,
        active,
        budget
      );
      if (itemVal !== undefined) return [itemVal];
    }
    if (allowObjectProps && isPlainObject(schema.properties)) {
      const obj: Record<string, unknown> = {};
      let count = 0;
      for (const key of Object.keys(schema.properties)) {
        if (count >= MAX_PARAM_EXPANSIONS || budget.remaining <= 0) break;
        if (UNSAFE_KEYS.has(key) || !Object.hasOwn(schema.properties, key)) continue;
        const propRes = resolver.resolveObject(schema.properties[key]);
        if (propRes?.record.readOnly === true) continue;
        const propVal = extractSchemaExample(
          schema.properties[key],
          resolver,
          false,
          depth + 1,
          active,
          budget
        );
        obj[key] = propVal !== undefined ? propVal : '';
        count++;
      }
      if (count > 0) return obj;
    }
    return undefined;
  } finally {
    active.delete(schema);
  }
}

function extractParamValue(param: Record<string, unknown>, resolver: OpenApiRefResolver): unknown {
  if (param.example !== undefined) return param.example;
  const fromExamples = firstExampleValue(param.examples, resolver);
  if (fromExamples !== undefined) return fromExamples;
  const allowObjectProps = param.style === 'deepObject';
  if (param.schema !== undefined) {
    const fromSchema = extractSchemaExample(param.schema, resolver, allowObjectProps);
    if (fromSchema !== undefined) return fromSchema;
  }
  if (isPlainObject(param.content)) {
    for (const key of Object.keys(param.content)) {
      if (UNSAFE_KEYS.has(key) || !Object.hasOwn(param.content, key)) continue;
      const media = param.content[key];
      if (!isPlainObject(media)) continue;
      if (media.example !== undefined) return media.example;
      const mediaEx = firstExampleValue(media.examples, resolver);
      if (mediaEx !== undefined) return mediaEx;
      if (media.schema !== undefined) {
        return extractSchemaExample(media.schema, resolver, allowObjectProps);
      }
    }
  }
  return undefined;
}

function scalarString(value: unknown): string {
  if (value === undefined || value === null) return '';
  return neutralizeTemplateBraces(readOpenApiScalar(value));
}

function readCleanDescription(param: Record<string, unknown>): string | undefined {
  return typeof param.description === 'string' && param.description !== ''
    ? neutralizeTemplateBraces(param.description)
    : undefined;
}

function makeField(
  makeId: (prefix: string) => string,
  prefix: string,
  name: string,
  value: string,
  required: boolean,
  description: string | undefined
): HttpField {
  return {
    id: makeId(prefix),
    name: neutralizeTemplateBraces(name),
    value,
    ...(required ? {} : { enabled: false }),
    ...(description !== undefined ? { description } : {})
  };
}

function flattenDeepObject(
  rootName: string,
  obj: Record<string, unknown>,
  required: boolean,
  description: string | undefined,
  makeId: (prefix: string) => string
): HttpField[] {
  const fields: HttpField[] = [];
  const stack: Array<{ prefix: string; record: Record<string, unknown>; depth: number }> = [
    { prefix: rootName, record: obj, depth: 0 }
  ];
  let visits = 0;
  while (stack.length > 0 && fields.length < MAX_PARAM_EXPANSIONS && visits < MAX_PARAM_VISITS) {
    const frame = stack.pop();
    if (!frame) break;
    visits++;
    const keys = Object.keys(frame.record);
    const nested: Array<{ prefix: string; record: Record<string, unknown>; depth: number }> = [];
    for (const key of keys) {
      if (fields.length >= MAX_PARAM_EXPANSIONS || visits >= MAX_PARAM_VISITS) break;
      visits++;
      if (UNSAFE_KEYS.has(key) || !Object.hasOwn(frame.record, key)) continue;
      const val = frame.record[key];
      const fieldName = `${frame.prefix}[${key}]`;
      if (isPlainObject(val) && frame.depth + 1 < MAX_DEEP_OBJECT_DEPTH) {
        nested.push({ prefix: fieldName, record: val, depth: frame.depth + 1 });
      } else if (Array.isArray(val)) {
        const joined = val.slice(0, MAX_PARAM_EXPANSIONS).map(scalarString).join(',');
        fields.push(makeField(makeId, 'param', fieldName, joined, required, description));
      } else {
        fields.push(
          makeField(makeId, 'param', fieldName, scalarString(val), required, description)
        );
      }
    }
    for (let i = nested.length - 1; i >= 0; i--) stack.push(nested[i]);
  }
  return fields.length > 0
    ? fields
    : [makeField(makeId, 'param', rootName, '', required, description)];
}

function serializeQueryParam(
  param: Record<string, unknown>,
  name: string,
  value: unknown,
  makeId: (prefix: string) => string
): HttpField[] {
  const required = param.required === true;
  const description = readCleanDescription(param);
  const style = typeof param.style === 'string' ? param.style : 'form';
  const explode = typeof param.explode === 'boolean' ? param.explode : style === 'form';

  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_PARAM_EXPANSIONS);
    if (items.length === 0) return [makeField(makeId, 'param', name, '', required, description)];
    if (explode) {
      return items.map(item =>
        makeField(makeId, 'param', name, scalarString(item), required, description)
      );
    }
    const sep = style === 'spaceDelimited' ? ' ' : style === 'pipeDelimited' ? '|' : ',';
    const joined = items.map(scalarString).join(sep);
    return [makeField(makeId, 'param', name, joined, required, description)];
  }

  if (isPlainObject(value)) {
    if (style === 'deepObject') {
      return flattenDeepObject(name, value, required, description, makeId);
    }
    const keys = Object.keys(value).filter(k => !UNSAFE_KEYS.has(k) && Object.hasOwn(value, k));
    if (keys.length === 0) return [makeField(makeId, 'param', name, '', required, description)];
    const limited = keys.slice(0, MAX_PARAM_EXPANSIONS);
    if (explode) {
      return limited.map(key =>
        makeField(makeId, 'param', key, scalarString(value[key]), required, description)
      );
    }
    const flat = limited.flatMap(key => [neutralizeTemplateBraces(key), scalarString(value[key])]);
    return [makeField(makeId, 'param', name, flat.join(','), required, description)];
  }

  return [makeField(makeId, 'param', name, scalarString(value), required, description)];
}

function serializeSimpleValue(value: unknown, explode: boolean): string {
  if (Array.isArray(value)) {
    return value.slice(0, MAX_PARAM_EXPANSIONS).map(scalarString).join(',');
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value)
      .filter(k => !UNSAFE_KEYS.has(k) && Object.hasOwn(value, k))
      .slice(0, MAX_PARAM_EXPANSIONS);
    if (explode) {
      return keys.map(k => `${neutralizeTemplateBraces(k)}=${scalarString(value[k])}`).join(',');
    }
    return keys.flatMap(k => [neutralizeTemplateBraces(k), scalarString(value[k])]).join(',');
  }
  return scalarString(value);
}

/** Merges path-item and operation parameters by `(name, in)` with operation taking precedence. */
export function mergeOpenApiParameters(
  pathParams: unknown,
  opParams: unknown,
  resolver: OpenApiRefResolver
): Record<string, unknown>[] {
  const merged: Record<string, unknown>[] = [];
  const indexByKey = new Map<string, number>();

  const addList = (list: unknown): void => {
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      const resolved = resolver.resolveObject(raw);
      if (!resolved) continue;
      const param = resolved.record;
      const name = typeof param.name === 'string' ? param.name : '';
      const loc = typeof param.in === 'string' ? param.in : '';
      if (name === '' || loc === '') continue;
      const key = loc === 'header' ? `header:${name.trim().toLowerCase()}` : `${loc}:${name}`;
      const existing = indexByKey.get(key);
      if (existing !== undefined) {
        merged[existing] = param;
      } else {
        indexByKey.set(key, merged.length);
        merged.push(param);
      }
    }
  };

  addList(pathParams);
  addList(opParams);
  return merged;
}

/** Splits merged OpenAPI parameters into path defaults, query fields, headers, and cookie count. */
export function readOpenApiParameters(
  params: readonly Record<string, unknown>[],
  resolver: OpenApiRefResolver,
  makeId: (prefix: string) => string,
  maxFields = MAX_REQUEST_FIELDS
): ReadParametersResult {
  const pathParams = new Map<string, PathParamValue>();
  const queryFields: HttpField[] = [];
  const headerFields: HttpField[] = [];
  let cookieCount = 0;
  let skippedCount = 0;

  for (const param of params) {
    const name = typeof param.name === 'string' ? param.name : '';
    const loc = typeof param.in === 'string' ? param.in : '';
    if (name === '') continue;

    if (loc === 'cookie') {
      cookieCount++;
      continue;
    }
    if (loc === 'header' && IGNORED_HEADERS.has(name.trim().toLowerCase())) {
      continue;
    }
    const remaining = maxFields - (queryFields.length + headerFields.length);
    if (loc !== 'path' && remaining <= 0) {
      skippedCount++;
      continue;
    }
    if (loc === 'header') {
      const value = extractParamValue(param, resolver);
      headerFields.push(
        makeField(
          makeId,
          'hdr',
          name,
          serializeSimpleValue(value, param.explode === true),
          param.required === true,
          readCleanDescription(param)
        )
      );
      continue;
    }
    if (loc === 'query') {
      const value = extractParamValue(param, resolver);
      const serialized = serializeQueryParam(param, name, value, makeId);
      if (serialized.length > remaining) {
        queryFields.push(...serialized.slice(0, remaining));
        skippedCount += serialized.length - remaining;
      } else {
        queryFields.push(...serialized);
      }
      continue;
    }
    if (loc === 'path') {
      const value = extractParamValue(param, resolver);
      pathParams.set(name, {
        value: serializeSimpleValue(value, param.explode === true),
        description: readCleanDescription(param)
      });
    }
  }

  return { pathParams, queryFields, headerFields, cookieCount, skippedCount };
}
