import { UNSAFE_KEYS } from './bounds';
import { isCredentialName } from './credentialNames';
import { MAX_BODY_VALUES } from './openApiJson';
import {
  createDocBodyBudget,
  MAX_DOC_BODY_PROPERTIES,
  MAX_DOC_BODY_VALUES,
  type OpenApiDocBodyBudget,
  type OpenApiSchemaCache
} from './openApiLimits';
import type { OpenApiRefResolver } from './openApiRefs';
import {
  cycleFallback,
  explicitSchemaValue,
  getDiscriminatorHints,
  numberDefault,
  primarySchemaType,
  resolveCompositeSchema,
  resolveDiscriminatorHint,
  selectNonNullBranch,
  stringFormatDefault,
  unwrapSchemaTarget,
  type DiscriminatorHint
} from './openApiSchemaDefaults';
import { isPlainObject, isRawNumber } from './openApiSniff';

export { primarySchemaType, resolveCompositeSchema, unwrapSchemaTarget };

const MAX_SCHEMA_DEPTH = 64;

interface SchemaBudget {
  values: number;
}

/** True when a property schema (unwrapping `$ref` and single-item `allOf`) marks `readOnly: true`. */
export function isPropertyReadOnly(rawProp: unknown, resolver: OpenApiRefResolver): boolean {
  if (isPlainObject(rawProp) && rawProp.readOnly === true) return true;
  const target = unwrapSchemaTarget(rawProp, resolver);
  return target?.record.readOnly === true;
}

type SynthFrame =
  | { kind: 'leave'; ref?: string; obj: Record<string, unknown> }
  | {
      kind: 'discriminator';
      holder: { value: unknown };
      hints: readonly DiscriminatorHint[];
      assign: (val: unknown) => void;
    }
  | {
      kind: 'visit';
      raw: unknown;
      depth: number;
      optional: boolean;
      parentKey?: string;
      assign: (val: unknown) => void;
    };

interface SynthState {
  budget: SchemaBudget;
  docBudget: OpenApiDocBodyBudget;
  cache?: OpenApiSchemaCache;
  activeRefs: Set<string>;
  activeObjs: Set<Record<string, unknown>>;
  stack: SynthFrame[];
  resolver: OpenApiRefResolver;
}

function consumeValue(state: SynthState): void {
  state.budget.values++;
  state.docBudget.values++;
  if (state.docBudget.values >= MAX_DOC_BODY_VALUES) state.docBudget.exhausted = true;
}

function remainingValueBudget(state: SynthState): number {
  return Math.min(
    MAX_BODY_VALUES - state.budget.values,
    MAX_DOC_BODY_VALUES - state.docBudget.values
  );
}

function pushContainerChildren(
  type: 'array' | 'object',
  effective: Record<string, unknown>,
  record: Record<string, unknown>,
  ref: string | undefined,
  depth: number,
  assign: (val: unknown) => void,
  state: SynthState
): void {
  if (type === 'array') {
    const arr: unknown[] = [];
    assign(arr);
    const itemSchema =
      effective.items ??
      (Array.isArray(effective.prefixItems) ? effective.prefixItems[0] : undefined);
    if (
      itemSchema === undefined ||
      depth + 1 > MAX_SCHEMA_DEPTH ||
      remainingValueBudget(state) <= 0
    ) {
      return;
    }
    if (ref !== undefined) state.activeRefs.add(ref);
    state.activeObjs.add(record);
    state.stack.push({ kind: 'leave', ref, obj: record });
    const idx = arr.length;
    arr.push(undefined);
    state.stack.push({
      kind: 'visit',
      raw: itemSchema,
      depth: depth + 1,
      optional: true,
      assign: val => {
        arr[idx] = val;
      }
    });
    return;
  }

  const obj: Record<string, unknown> = {};
  assign(obj);
  const remaining = remainingValueBudget(state);
  if (!isPlainObject(effective.properties) || depth + 1 > MAX_SCHEMA_DEPTH || remaining <= 0) {
    return;
  }
  const props = effective.properties;
  const keys: string[] = [];
  for (const key of Object.keys(props)) {
    if (keys.length >= remaining) break;
    if (state.docBudget.properties >= MAX_DOC_BODY_PROPERTIES) {
      state.docBudget.exhausted = true;
      break;
    }
    state.docBudget.properties++;
    if (UNSAFE_KEYS.has(key) || !Object.hasOwn(props, key)) continue;
    if (isPropertyReadOnly(props[key], state.resolver)) continue;
    keys.push(key);
  }
  if (keys.length === 0) return;
  if (ref !== undefined) state.activeRefs.add(ref);
  state.activeObjs.add(record);
  state.stack.push({ kind: 'leave', ref, obj: record });
  for (let i = keys.length - 1; i >= 0; i--) {
    const key = keys[i];
    state.stack.push({
      kind: 'visit',
      raw: props[key],
      depth: depth + 1,
      optional: true,
      parentKey: key,
      assign: val => {
        obj[key] = val;
      }
    });
  }
}

function sanitizeCredentialPropertyValue(parentKey: string | undefined, val: unknown): unknown {
  if (parentKey === undefined || !isCredentialName(parentKey)) return val;
  if (typeof val === 'number' || typeof val === 'boolean' || isRawNumber(val)) return '';
  return val;
}

function applyDiscriminatorHints(
  target: unknown,
  hints: readonly DiscriminatorHint[],
  assign: (val: unknown) => void
): void {
  if (!isPlainObject(target)) return;
  let copy: Record<string, unknown> | undefined;
  for (const hint of hints) {
    if (!Object.hasOwn(target, hint.propName) || target[hint.propName] === 'string') {
      if (!copy) copy = { ...target };
      copy[hint.propName] = hint.value;
    }
  }
  if (copy) assign(copy);
}

function pushAlternativeFrame(
  altList: readonly unknown[],
  effective: Record<string, unknown>,
  compositeHints: readonly DiscriminatorHint[] | undefined,
  record: Record<string, unknown>,
  ref: string | undefined,
  frame: Extract<SynthFrame, { kind: 'visit' }>,
  state: SynthState
): void {
  if (frame.depth + 1 > MAX_SCHEMA_DEPTH) {
    consumeValue(state);
    frame.assign(null);
    return;
  }
  const chosen = selectNonNullBranch(altList, state.resolver);
  if (ref !== undefined) state.activeRefs.add(ref);
  state.activeObjs.add(record);
  state.stack.push({ kind: 'leave', ref, obj: record });
  const disc = resolveDiscriminatorHint(effective, chosen);
  const hints = disc ? (compositeHints ? [...compositeHints, disc] : [disc]) : compositeHints;
  if (hints) {
    const holder: { value: unknown } = { value: undefined };
    state.stack.push({ kind: 'discriminator', holder, hints, assign: frame.assign });
    state.stack.push({
      kind: 'visit',
      raw: chosen,
      depth: frame.depth + 1,
      optional: frame.optional,
      parentKey: frame.parentKey,
      assign: val => {
        holder.value = val;
        frame.assign(val);
      }
    });
    return;
  }
  state.stack.push({
    kind: 'visit',
    raw: chosen,
    depth: frame.depth + 1,
    optional: frame.optional,
    parentKey: frame.parentKey,
    assign: frame.assign
  });
}

function visitSchemaFrame(frame: Extract<SynthFrame, { kind: 'visit' }>, state: SynthState): void {
  if (frame.optional && remainingValueBudget(state) <= 0) return;
  const resolved = unwrapSchemaTarget(frame.raw, state.resolver);
  if (!resolved) {
    consumeValue(state);
    frame.assign(null);
    return;
  }
  const { record, ref } = resolved;
  if ((ref !== undefined && state.activeRefs.has(ref)) || state.activeObjs.has(record)) {
    consumeValue(state);
    frame.assign(cycleFallback(record));
    return;
  }

  const hasComposite =
    Array.isArray(record.allOf) ||
    ((Array.isArray(record.oneOf) || Array.isArray(record.anyOf)) &&
      isPlainObject(record.properties));
  const effective = hasComposite
    ? (resolveCompositeSchema(record, state.resolver, state.docBudget, state.cache) ?? record)
    : record;
  const compositeHints = getDiscriminatorHints(effective);
  const assignWithHints = (val: unknown): void => {
    const cleaned = sanitizeCredentialPropertyValue(frame.parentKey, val);
    frame.assign(cleaned);
    if (compositeHints) applyDiscriminatorHints(cleaned, compositeHints, frame.assign);
  };

  const explicit = explicitSchemaValue(effective);
  if (explicit.found) {
    consumeValue(state);
    const type = primarySchemaType(effective);
    const val =
      type === 'string' && isRawNumber(explicit.value) ? explicit.value.raw : explicit.value;
    assignWithHints(val);
    return;
  }

  const altList =
    Array.isArray(effective.oneOf) && effective.oneOf.length > 0
      ? effective.oneOf
      : Array.isArray(effective.anyOf) && effective.anyOf.length > 0
        ? effective.anyOf
        : undefined;
  if (altList && !isPlainObject(effective.properties) && effective.items === undefined) {
    pushAlternativeFrame(altList, effective, compositeHints, record, ref, frame, state);
    return;
  }

  const type = primarySchemaType(effective);
  consumeValue(state);
  if (type === 'array' || type === 'object') {
    if (compositeHints) {
      const holder: { value: unknown } = { value: undefined };
      state.stack.push({
        kind: 'discriminator',
        holder,
        hints: compositeHints,
        assign: frame.assign
      });
      pushContainerChildren(
        type,
        effective,
        record,
        ref,
        frame.depth,
        val => {
          holder.value = val;
          frame.assign(val);
        },
        state
      );
    } else {
      pushContainerChildren(type, effective, record, ref, frame.depth, frame.assign, state);
    }
  } else if (type === 'boolean') {
    assignWithHints(false);
  } else if (type === 'integer') {
    assignWithHints(numberDefault(effective, true));
  } else if (type === 'number') {
    assignWithHints(numberDefault(effective, false));
  } else if (type === 'string') {
    assignWithHints(stringFormatDefault(effective.format));
  } else {
    frame.assign(null);
  }
}

/** Iteratively synthesizes an example JSON value from an OpenAPI schema within per-body and document bounds. */
export function synthesizeSchemaValue(
  rawSchema: unknown,
  resolver: OpenApiRefResolver,
  docBudget: OpenApiDocBodyBudget = createDocBodyBudget(),
  cache?: OpenApiSchemaCache
): unknown {
  let rootValue: unknown = null;
  const state: SynthState = {
    budget: { values: 0 },
    docBudget,
    cache,
    activeRefs: new Set(),
    activeObjs: new Set(),
    stack: [
      {
        kind: 'visit',
        raw: rawSchema,
        depth: 0,
        optional: false,
        assign: val => {
          rootValue = val;
        }
      }
    ],
    resolver
  };

  while (state.stack.length > 0) {
    const frame = state.stack.pop();
    if (!frame) break;
    if (frame.kind === 'leave') {
      if (frame.ref !== undefined) state.activeRefs.delete(frame.ref);
      state.activeObjs.delete(frame.obj);
      continue;
    }
    if (frame.kind === 'discriminator') {
      applyDiscriminatorHints(frame.holder.value, frame.hints, frame.assign);
      continue;
    }
    visitSchemaFrame(frame, state);
  }
  return rootValue;
}
