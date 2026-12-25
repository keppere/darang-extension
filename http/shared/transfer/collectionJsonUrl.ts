import { isRecord } from '@shared/utils/guards';
import type { HttpField } from '@ext/http/shared/collection.types';
import {
  makeCollectionId,
  readDescription,
  readJsonText,
  readKvFields,
  type CollectionReadContext
} from './collectionJsonParts';

function safeDecodePercent(text: string): string {
  return text.replace(/(?:%[0-9A-Fa-f]{2})+/g, run => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

function recordPathVarValue(
  ctx: CollectionReadContext,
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

function resolvePathVar(
  ctx: CollectionReadContext,
  baseName: string,
  value: string,
  description?: string
): string {
  if (value === '') {
    const existingFirst = ctx.pathVarFirst.get(baseName);
    if (existingFirst !== undefined) return existingFirst;
    if (ctx.usedVarNames.has(baseName)) {
      ctx.pathVarFirst.set(baseName, baseName);
      return baseName;
    }
    ctx.usedVarNames.add(baseName);
    ctx.pathVarFirst.set(baseName, baseName);
    ctx.pathVars.set(baseName, { value: '', description });
    return baseName;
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

  let candidate = baseName;
  let suffix = 2;
  while (ctx.usedVarNames.has(candidate)) {
    candidate = `${baseName}_${suffix}`;
    suffix++;
  }
  ctx.usedVarNames.add(candidate);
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
  const queryIdx = rawUrl.indexOf('?');
  if (queryIdx === -1) return { url: rawUrl, params: [] };
  const hashIdx = rawUrl.indexOf('#', queryIdx);
  const query = hashIdx === -1 ? rawUrl.slice(queryIdx + 1) : rawUrl.slice(queryIdx + 1, hashIdx);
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
  return { url: rawUrl.slice(0, queryIdx), params };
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
      const name = readJsonText(entry.key).trim();
      if (name === '') continue;
      const val = readJsonText(entry.value);
      const description = readDescription(entry.description);
      localAllocated.set(name, resolvePathVar(ctx, name, val, description));
    }
  }

  const hasExplicitQuery = Array.isArray(value.query);
  const explicitParams = hasExplicitQuery ? readKvFields(value.query, ctx, 'param') : [];
  const host = Array.isArray(value.host)
    ? value.host.filter((s): s is string => typeof s === 'string').join('.')
    : typeof value.host === 'string'
      ? value.host
      : '';
  const protocol = typeof value.protocol === 'string' ? value.protocol.trim() : '';

  if (host !== '' || protocol !== '') {
    const port = typeof value.port === 'string' && value.port !== '' ? `:${value.port}` : '';
    const rawPath = Array.isArray(value.path)
      ? value.path.filter((s): s is string => typeof s === 'string').join('/')
      : typeof value.path === 'string'
        ? value.path
        : '';
    const path = rawPath === '' ? '' : rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
    const prefix = protocol !== '' ? `${protocol}://` : '';
    return {
      url: `${prefix}${host}${port}${replacePathVarsInPath(path, ctx, localAllocated)}`,
      params: explicitParams
    };
  }

  const raw = typeof value.raw === 'string' ? value.raw : '';
  if (hasExplicitQuery) {
    const base = explicitParams.length > 0 ? splitRawQuery(raw, ctx).url : raw;
    return { url: replacePathVarsInUrl(base, ctx, localAllocated), params: explicitParams };
  }
  const split = splitRawQuery(raw, ctx);
  return { url: replacePathVarsInUrl(split.url, ctx, localAllocated), params: split.params };
}
