import { UNSAFE_KEYS } from './bounds';
import { MAX_BODY_VALUES } from './openApiJson';
import {
  createDocBodyBudget,
  MAX_DOC_BODY_PROPERTIES,
  type OpenApiDocBodyBudget,
  type OpenApiSchemaCache
} from './openApiLimits';
import type { OpenApiRefResolver } from './openApiRefs';
import { isPlainObject, isRawNumber } from './openApiSniff';

const MAX_ALL_OF_BRANCHES = 200;
const MAX_UNWRAP_STEPS = 16;
const MAX_MERGED_PROPS = MAX_BODY_VALUES * 2;
const METADATA_ONLY_KEYS: ReadonlySet<string> = new Set([
  'description',
  'title',
  'deprecated',
  'xml',
  'externalDocs'
]);

/** Returns the primary non-null JSON Schema type of an OpenAPI 3.0/3.1 schema record. */
export function primarySchemaType(schema: Record<string, unknown>): string | undefined {
  if (typeof schema.type === 'string') return schema.type;
  if (Array.isArray(schema.type)) {
    let sawNull = false;
    for (const entry of schema.type) {
      if (typeof entry !== 'string') continue;
      if (entry === 'null') sawNull = true;
      else return entry;
    }
    return sawNull ? 'null' : undefined;
  }
  if (isPlainObject(schema.properties) || schema.additionalProperties !== undefined) {
    return 'object';
  }
  if (schema.items !== undefined || Array.isArray(schema.prefixItems)) return 'array';
  return undefined;
}

export function cycleFallback(schema: Record<string, unknown>): unknown {
  const type = primarySchemaType(schema);
  if (type === 'array') return [];
  if (type === 'object') return {};
  return null;
}

export interface DiscriminatorHint {
  propName: string;
  value: string;
}

const discriminatorHintsBySchema = new WeakMap<object, DiscriminatorHint[]>();

export function getDiscriminatorHints(
  schema: Record<string, unknown>
): readonly DiscriminatorHint[] | undefined {
  return discriminatorHintsBySchema.get(schema);
}

export function selectNonNullBranch(
  branches: readonly unknown[],
  resolver: OpenApiRefResolver
): unknown {
  for (const branch of branches) {
    const resolved = resolver.resolveObject(branch);
    if (!resolved || primarySchemaType(resolved.record) !== 'null') return branch;
  }
  return branches[0];
}

export function numberDefault(schema: Record<string, unknown>, isInteger: boolean): number {
  const minRaw = schema.minimum;
  const minVal = isRawNumber(minRaw)
    ? minRaw.value
    : typeof minRaw === 'number'
      ? minRaw
      : undefined;
  if (schema.exclusiveMinimum === true && minVal !== undefined && Number.isFinite(minVal)) {
    if (minVal >= 0) return isInteger ? Math.floor(minVal) + 1 : minVal + 1;
  } else if (minVal !== undefined && Number.isFinite(minVal) && minVal > 0) {
    return isInteger ? Math.ceil(minVal) : minVal;
  }
  const exMinRaw = schema.exclusiveMinimum;
  const exMinVal = isRawNumber(exMinRaw)
    ? exMinRaw.value
    : typeof exMinRaw === 'number'
      ? exMinRaw
      : undefined;
  if (exMinVal !== undefined && Number.isFinite(exMinVal) && exMinVal >= 0) {
    return isInteger ? Math.floor(exMinVal) + 1 : exMinVal + 1;
  }
  return 0;
}

export function stringFormatDefault(format: unknown): string {
  switch (format) {
    case 'date':
      return '2024-01-01';
    case 'date-time':
      return '2024-01-01T00:00:00Z';
    case 'time':
      return '00:00:00Z';
    case 'email':
    case 'idn-email':
      return 'user@example.com';
    case 'uuid':
      return '00000000-0000-0000-0000-000000000000';
    case 'uri':
    case 'url':
    case 'iri':
      return 'https://example.com';
    case 'uri-reference':
    case 'iri-reference':
      return '/example';
    case 'hostname':
    case 'idn-hostname':
      return 'example.com';
    case 'ipv4':
      return '192.0.2.1';
    case 'ipv6':
      return '2001:db8::1';
    case 'byte':
      return 'ZXhhbXBsZQ==';
    case 'binary':
    case 'password':
      return '';
    default:
      return 'string';
  }
}

export function explicitSchemaValue(
  schema: Record<string, unknown>
): { found: true; value: unknown } | { found: false } {
  if (schema.format === 'password') return { found: true, value: '' };
  if (schema.example !== undefined) return { found: true, value: schema.example };
  if (
    Array.isArray(schema.examples) &&
    schema.examples.length > 0 &&
    schema.examples[0] !== undefined
  ) {
    return { found: true, value: schema.examples[0] };
  }
  if (schema.default !== undefined) return { found: true, value: schema.default };
  if (schema.const !== undefined) return { found: true, value: schema.const };
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return { found: true, value: schema.enum[0] };
  }
  return { found: false };
}

function isTrivialSingleAllOf(record: Record<string, unknown>): boolean {
  if (!Array.isArray(record.allOf) || record.allOf.length !== 1) return false;
  for (const key of Object.keys(record)) {
    if (key === 'allOf' || METADATA_ONLY_KEYS.has(key) || UNSAFE_KEYS.has(key)) continue;
    return false;
  }
  return true;
}

/** Resolves `$ref` chains and unwraps single-element metadata-only `allOf` wrappers to their target schema. */
export function unwrapSchemaTarget(
  rawSchema: unknown,
  resolver: OpenApiRefResolver
): { record: Record<string, unknown>; ref?: string } | undefined {
  let current: unknown = rawSchema;
  let lastRef: string | undefined;
  const visited = new Set<object>();

  for (let step = 0; step < MAX_UNWRAP_STEPS; step++) {
    const resolved = resolver.resolveObject(current);
    if (!resolved) return undefined;
    if (resolved.ref !== undefined) lastRef = resolved.ref;
    const record = resolved.record;
    if (!isTrivialSingleAllOf(record)) return { record, ref: lastRef };
    if (visited.has(record)) return undefined;
    visited.add(record);
    current = (record.allOf as unknown[])[0];
  }
  return undefined;
}

function mergeSchemaFields(
  current: Record<string, unknown>,
  merged: Record<string, unknown>,
  mergedProps: Record<string, unknown>,
  mergedRequired: Set<string>,
  propCounter: { count: number },
  docBudget: OpenApiDocBodyBudget
): void {
  for (const key of Object.keys(current)) {
    if (UNSAFE_KEYS.has(key) || !Object.hasOwn(current, key)) continue;
    if (key === 'allOf' || key === 'oneOf' || key === 'anyOf') continue;
    if (key === 'properties' && isPlainObject(current.properties)) {
      for (const propKey of Object.keys(current.properties)) {
        if (propCounter.count >= MAX_MERGED_PROPS) break;
        if (docBudget.properties >= MAX_DOC_BODY_PROPERTIES) {
          docBudget.exhausted = true;
          break;
        }
        docBudget.properties++;
        if (UNSAFE_KEYS.has(propKey) || !Object.hasOwn(current.properties, propKey)) continue;
        if (!Object.hasOwn(mergedProps, propKey)) propCounter.count++;
        mergedProps[propKey] = current.properties[propKey];
      }
      continue;
    }
    if (key === 'required' && Array.isArray(current.required)) {
      for (const req of current.required) {
        if (typeof req === 'string') mergedRequired.add(req);
      }
      continue;
    }
    if (merged[key] === undefined) merged[key] = current[key];
  }
}

/** Flattens `allOf` and selected `oneOf`/`anyOf` branches iteratively, cached per schema object. */
export function resolveCompositeSchema(
  rawSchema: unknown,
  resolver: OpenApiRefResolver,
  docBudget: OpenApiDocBodyBudget = createDocBodyBudget(),
  cache?: OpenApiSchemaCache
): Record<string, unknown> | undefined {
  const rootRes = unwrapSchemaTarget(rawSchema, resolver);
  if (!rootRes) return undefined;
  const root = rootRes.record;
  if (!Array.isArray(root.allOf) && !Array.isArray(root.oneOf) && !Array.isArray(root.anyOf)) {
    return root;
  }
  const cached = cache?.composite.get(root);
  if (cached) return cached;

  const mergedProps: Record<string, unknown> = {};
  const mergedRequired = new Set<string>();
  const merged: Record<string, unknown> = {};
  const discHints: DiscriminatorHint[] = [];
  const visited = new Set<object>();
  const visitedRefs = new Set<string>();
  const stack: Array<{ record: Record<string, unknown>; ref?: string }> = [
    { record: root, ref: rootRes.ref }
  ];
  const propCounter = { count: 0 };
  let branches = 0;

  const pushSub = (raw: unknown): unknown => {
    const sub = resolver.resolveObject(raw);
    if (sub && (sub.ref === undefined || !visitedRefs.has(sub.ref))) {
      stack.push(sub);
    }
    return raw;
  };

  while (stack.length > 0 && branches < MAX_ALL_OF_BRANCHES) {
    if (docBudget.properties >= MAX_DOC_BODY_PROPERTIES) {
      docBudget.exhausted = true;
      break;
    }
    const entry = stack.pop();
    if (!entry) continue;
    if (visited.has(entry.record) || (entry.ref !== undefined && visitedRefs.has(entry.ref))) {
      continue;
    }
    visited.add(entry.record);
    if (entry.ref !== undefined) visitedRefs.add(entry.ref);
    branches++;
    const current = entry.record;
    mergeSchemaFields(current, merged, mergedProps, mergedRequired, propCounter, docBudget);

    const altList =
      Array.isArray(current.oneOf) && current.oneOf.length > 0
        ? current.oneOf
        : Array.isArray(current.anyOf) && current.anyOf.length > 0
          ? current.anyOf
          : undefined;
    if (altList) {
      const chosen = selectNonNullBranch(altList, resolver);
      const hint = resolveDiscriminatorHint(current, chosen);
      if (hint) discHints.push(hint);
      pushSub(chosen);
    }
    if (Array.isArray(current.allOf)) {
      for (let i = current.allOf.length - 1; i >= 0; i--) {
        pushSub(current.allOf[i]);
      }
    }
  }

  // Own properties on the root schema override properties inherited from `allOf` branches.
  if (isPlainObject(root.properties)) {
    for (const propKey of Object.keys(root.properties)) {
      if (UNSAFE_KEYS.has(propKey) || !Object.hasOwn(root.properties, propKey)) continue;
      mergedProps[propKey] = root.properties[propKey];
    }
  }
  if (Object.keys(mergedProps).length > 0) merged.properties = mergedProps;
  if (mergedRequired.size > 0) merged.required = [...mergedRequired];
  if (discHints.length > 0) discriminatorHintsBySchema.set(merged, discHints);
  if (!docBudget.exhausted) cache?.composite.set(root, merged);
  return merged;
}

/** Resolves the expected discriminator property value for a chosen `oneOf`/`anyOf` branch. */
export function resolveDiscriminatorHint(
  effective: Record<string, unknown>,
  branch: unknown
): DiscriminatorHint | undefined {
  if (!isPlainObject(effective.discriminator)) return undefined;
  const propName =
    typeof effective.discriminator.propertyName === 'string'
      ? effective.discriminator.propertyName
      : '';
  if (propName === '' || UNSAFE_KEYS.has(propName)) return undefined;
  const branchRef =
    isPlainObject(branch) && typeof branch.$ref === 'string' ? branch.$ref : undefined;
  if (!branchRef) return undefined;

  if (isPlainObject(effective.discriminator.mapping)) {
    const mapping = effective.discriminator.mapping;
    for (const key of Object.keys(mapping)) {
      if (!UNSAFE_KEYS.has(key) && Object.hasOwn(mapping, key) && mapping[key] === branchRef) {
        return { propName, value: key };
      }
    }
  }
  const slash = branchRef.lastIndexOf('/');
  if (slash !== -1 && slash + 1 < branchRef.length) {
    return { propName, value: branchRef.slice(slash + 1) };
  }
  return undefined;
}
