import { isRecord } from '@shared/utils/guards';
import type { HttpField } from '@ext/http/shared/collection.types';
import { makeCollectionId, readKvFields, type CollectionReadContext } from './collectionJsonParts';
import {
  readDescription,
  readScalarText,
  safeDecodePercent,
  splitUrlQueryAndFragment
} from './textHelpers';

export interface PathVarState {
  usedVarNames: Set<string>;
  collectionVarValues: Map<string, string>;
  pathVarFirst: Map<string, string>;
  pathVarByValue: Map<string, Map<string, string>>;
  pathVarNextSuffix: Map<string, number>;
  pathVars: Map<string, { value: string; description?: string }>;
}

function recordPathVarValue(
  ctx: PathVarState,
  baseName: string,
  value: string,
  allocated: string
): void {
  let byValue = ctx.pathVarByValue.get(baseName);
  if (!byValue) {
    byValue = new Map();
    ctx.pathVarByValue.set(baseName, byValue);
  }
  byValue.set(value, allocated);
}

function allocateFreshPathVarName(ctx: PathVarState, baseName: string): string {
  let candidate = baseName;
  if (ctx.usedVarNames.has(candidate)) {
    let suffix = ctx.pathVarNextSuffix.get(baseName) ?? 2;
    candidate = `${baseName}_${suffix}`;
    while (ctx.usedVarNames.has(candidate)) {
      suffix++;
      candidate = `${baseName}_${suffix}`;
    }
    ctx.pathVarNextSuffix.set(baseName, suffix + 1);
  }
  ctx.usedVarNames.add(candidate);
  return candidate;
}

export function resolvePathVar(
  ctx: PathVarState,
  baseName: string,
  value: string,
  description?: string
): string {
  if (value === '') {
    const existingFirst = ctx.pathVarFirst.get(baseName);
    if (existingFirst !== undefined) return existingFirst;
    const candidate = allocateFreshPathVarName(ctx, baseName);
    ctx.pathVarFirst.set(baseName, candidate);
    ctx.pathVars.set(candidate, { value: '', description });
    return candidate;
  }

  const reused = ctx.pathVarByValue.get(baseName)?.get(value);
  if (reused !== undefined) return reused;

  if (ctx.collectionVarValues.get(baseName) === value) {
    recordPathVarValue(ctx, baseName, value, baseName);
    if (!ctx.pathVarFirst.has(baseName)) ctx.pathVarFirst.set(baseName, baseName);
    return baseName;
  }

  const first = ctx.pathVarFirst.get(baseName);
  const firstEntry = first !== undefined ? ctx.pathVars.get(first) : undefined;
  if (first !== undefined && firstEntry !== undefined && firstEntry.value === '') {
    ctx.pathVars.set(first, { value, description: description ?? firstEntry.description });
    recordPathVarValue(ctx, baseName, value, first);
    return first;
  }

  const candidate = allocateFreshPathVarName(ctx, baseName);
  ctx.pathVars.set(candidate, { value, description });
  recordPathVarValue(ctx, baseName, value, candidate);
  if (!ctx.pathVarFirst.has(baseName)) ctx.pathVarFirst.set(baseName, candidate);
  return candidate;
}

function replacePathVarsInPath(
  path: string,
  ctx: CollectionReadContext,
  localAllocated?: ReadonlyMap<string, string>
): string {
  return path
    .split('/')
    .map(segment => {
      const match = /^:([A-Za-z_][A-Za-z0-9_-]*)$/.exec(segment);
      if (!match) return segment;
      const name = match[1];
      const allocated = localAllocated?.get(name) ?? resolvePathVar(ctx, name, '');
      return `{{${allocated}}}`;
    })
    .join('/');
}

function replacePathVarsInUrl(
  rawUrl: string,
  ctx: CollectionReadContext,
  localAllocated?: ReadonlyMap<string, string>
): string {
  const schemeIdx = rawUrl.indexOf('://');
  const searchFrom = schemeIdx === -1 ? 0 : schemeIdx + 3;
  const slashIdx = rawUrl.indexOf('/', searchFrom);
  if (slashIdx === -1) return rawUrl;
  const endIdx = rawUrl.search(/[?#]/);
  const pathEnd = endIdx !== -1 && endIdx > slashIdx ? endIdx : rawUrl.length;
  return `${rawUrl.slice(0, slashIdx)}${replacePathVarsInPath(rawUrl.slice(slashIdx, pathEnd), ctx, localAllocated)}${rawUrl.slice(pathEnd)}`;
}

function splitRawQuery(
  rawUrl: string,
  ctx: CollectionReadContext
): { url: string; params: HttpField[] } {
  const { beforeQuery, query, fragment } = splitUrlQueryAndFragment(rawUrl);
  if (query === undefined) return { url: rawUrl, params: [] };
  const params: HttpField[] = [];
  if (query !== '') {
    for (const pair of query.split('&')) {
      if (pair === '') continue;
      const eq = pair.indexOf('=');
      // `fillUrl` encodes params with RFC 3986 percent-encoding, so decode `%XX` only and keep `+`.
      params.push({
        id: makeCollectionId(ctx, 'param'),
        name: safeDecodePercent(eq === -1 ? pair : pair.slice(0, eq)),
        value: eq === -1 ? '' : safeDecodePercent(pair.slice(eq + 1))
      });
    }
  }
  return { url: `${beforeQuery}${fragment}`, params };
}

function readPort(value: unknown): string {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed !== '' ? `:${trimmed}` : '';
  }
  if (typeof value === 'number' && Number.isFinite(value)) return `:${value}`;
  return '';
}

function readFragment(value: Record<string, unknown>, raw: string): string {
  if (typeof value.hash === 'string' && value.hash !== '') {
    return value.hash.startsWith('#') ? value.hash : `#${value.hash}`;
  }
  return raw !== '' ? splitUrlQueryAndFragment(raw).fragment : '';
}

export function readV2Url(
  value: unknown,
  ctx: CollectionReadContext
): { url: string; params: HttpField[] } {
  if (typeof value === 'string') {
    const split = splitRawQuery(value, ctx);
    return { url: replacePathVarsInUrl(split.url, ctx), params: split.params };
  }
  if (!isRecord(value)) return { url: '', params: [] };

  const localAllocated = new Map<string, string>();
  if (Array.isArray(value.variable)) {
    for (const entry of value.variable) {
      if (!isRecord(entry)) continue;
      const name = readScalarText(entry.key).trim();
      if (name === '') continue;
      const val = readScalarText(entry.value);
      const description = readDescription(entry.description);
      localAllocated.set(name, resolvePathVar(ctx, name, val, description));
    }
  }

  const raw = typeof value.raw === 'string' ? value.raw : '';
  const hasExplicitQuery = Array.isArray(value.query);
  const explicitParams = hasExplicitQuery ? readKvFields(value.query, ctx, 'param') : [];
  const host = Array.isArray(value.host)
    ? value.host.filter((s): s is string => typeof s === 'string').join('.')
    : typeof value.host === 'string'
      ? value.host
      : '';
  const protocol = typeof value.protocol === 'string' ? value.protocol.trim() : '';

  if (host !== '' || protocol !== '') {
    const port = readPort(value.port);
    const rawPath = Array.isArray(value.path)
      ? value.path.filter((s): s is string => typeof s === 'string').join('/')
      : typeof value.path === 'string'
        ? value.path
        : '';
    const path = rawPath === '' ? '' : rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
    const prefix = protocol !== '' ? `${protocol}://` : '';
    const fragment = readFragment(value, raw);
    const params = hasExplicitQuery ? explicitParams : splitRawQuery(raw, ctx).params;
    return {
      url: `${prefix}${host}${port}${replacePathVarsInPath(path, ctx, localAllocated)}${fragment}`,
      params
    };
  }

  if (hasExplicitQuery) {
    // Keep any inline query in `raw` when no enabled explicit params were appended to it.
    const hasEnabledExplicit = explicitParams.some(p => p.enabled !== false);
    const base = hasEnabledExplicit ? splitRawQuery(raw, ctx).url : raw;
    return { url: replacePathVarsInUrl(base, ctx, localAllocated), params: explicitParams };
  }
  const split = splitRawQuery(raw, ctx);
  return { url: replacePathVarsInUrl(split.url, ctx, localAllocated), params: split.params };
}
