import { UNSAFE_KEYS } from './bounds';
import { isPlainObject } from './openApiDocument';
import { safeDecodePercent } from './textHelpers';

const MAX_REF_CHAIN = 50;

export interface ResolvedRef {
  record: Record<string, unknown>;
  ref?: string;
}

export interface OpenApiRefResolver {
  resolvePointer(ref: string): unknown;
  resolveObject(node: unknown): ResolvedRef | undefined;
  getRemoteRefCount(): number;
}

function decodePointerToken(segment: string): string {
  // RFC 6901 URI fragment representation decodes percent-escapes before JSON Pointer `~1`/`~0`.
  return safeDecodePercent(segment).replace(/~1/g, '/').replace(/~0/g, '~');
}

function lookupPointer(root: Record<string, unknown>, ref: string): unknown {
  if (ref === '#') return root;
  if (!ref.startsWith('#/')) return undefined;
  const segments = ref.slice(2).split('/');
  let current: unknown = root;
  for (const segment of segments) {
    const token = decodePointerToken(segment);
    if (UNSAFE_KEYS.has(token)) return undefined;
    if (isPlainObject(current)) {
      if (!Object.hasOwn(current, token)) return undefined;
      current = current[token];
    } else if (Array.isArray(current)) {
      if (!/^(?:0|[1-9]\d*)$/.test(token)) return undefined;
      const idx = Number(token);
      if (idx >= current.length) return undefined;
      current = current[idx];
    } else {
      return undefined;
    }
  }
  return current;
}

function hasSiblingKeys(record: Record<string, unknown>): boolean {
  for (const key of Object.keys(record)) {
    if (key !== '$ref' && !UNSAFE_KEYS.has(key)) return true;
  }
  return false;
}

function mergeRequiredLists(base: unknown, overlay: unknown): unknown {
  if (!Array.isArray(base) || !Array.isArray(overlay)) return overlay;
  const seen = new Set<unknown>();
  const out: unknown[] = [];
  for (const item of base) {
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  for (const item of overlay) {
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

function mergePropertyMaps(base: unknown, overlay: unknown): unknown {
  if (!isPlainObject(base) || !isPlainObject(overlay)) return overlay;
  const merged: Record<string, unknown> = {};
  for (const key of Object.keys(base)) {
    if (!UNSAFE_KEYS.has(key) && Object.hasOwn(base, key)) merged[key] = base[key];
  }
  for (const key of Object.keys(overlay)) {
    if (!UNSAFE_KEYS.has(key) && Object.hasOwn(overlay, key)) merged[key] = overlay[key];
  }
  return merged;
}

function mergeSiblings(
  base: Record<string, unknown>,
  overlays: readonly Record<string, unknown>[]
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...base };
  for (let i = overlays.length - 1; i >= 0; i--) {
    const overlay = overlays[i];
    for (const key of Object.keys(overlay)) {
      if (key === '$ref' || UNSAFE_KEYS.has(key) || !Object.hasOwn(overlay, key)) continue;
      if (key === 'properties') {
        merged.properties = mergePropertyMaps(merged.properties, overlay.properties);
      } else if (key === 'required') {
        merged.required = mergeRequiredLists(merged.required, overlay.required);
      } else {
        merged[key] = overlay[key];
      }
    }
  }
  return merged;
}

/** Resolves local `#/...` JSON Pointers with caching, cycle protection, and remote-ref counting. */
export function createRefResolver(root: Record<string, unknown>): OpenApiRefResolver {
  const cache = new Map<string, unknown>();
  const resolvedByNode = new WeakMap<object, ResolvedRef>();
  const remoteRefs = new Set<string>();

  const resolvePointer = (ref: string): unknown => {
    if (cache.has(ref)) return cache.get(ref);
    const target = lookupPointer(root, ref);
    cache.set(ref, target);
    return target;
  };

  const resolveObject = (node: unknown): ResolvedRef | undefined => {
    if (!isPlainObject(node)) return undefined;
    if (typeof node.$ref !== 'string') return { record: node };
    const cached = resolvedByNode.get(node);
    if (cached) return cached;

    let current: Record<string, unknown> = node;
    let lastRef: string | undefined;
    const visited = new Set<string>();
    const overlays: Record<string, unknown>[] = [];

    for (let step = 0; step < MAX_REF_CHAIN; step++) {
      if (typeof current.$ref !== 'string') {
        const record = overlays.length > 0 ? mergeSiblings(current, overlays) : current;
        const result: ResolvedRef = { record, ref: lastRef };
        resolvedByNode.set(node, result);
        return result;
      }
      const ref = current.$ref;
      if (!ref.startsWith('#')) {
        remoteRefs.add(ref);
        return undefined;
      }
      if (visited.has(ref)) return undefined;
      visited.add(ref);
      if (hasSiblingKeys(current)) overlays.push(current);
      const target = resolvePointer(ref);
      if (!isPlainObject(target)) return undefined;
      lastRef = ref;
      current = target;
    }
    return undefined;
  };

  return {
    resolvePointer,
    resolveObject,
    getRemoteRefCount: () => remoteRefs.size
  };
}
