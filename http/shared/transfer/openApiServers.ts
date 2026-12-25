import type { HttpVariable } from '@ext/http/shared/collection.types';
import { UNSAFE_KEYS } from './bounds';
import { resolvePathVar, type PathVarState } from './collectionJsonUrl';
import type { OpenApiEnvironment } from './importResult';
import {
  isPlainObject,
  neutralizeTemplateBraces,
  neutralizeUrlBraces,
  readOpenApiScalar
} from './openApiDocument';
import { MAX_OPENAPI_SERVERS, MAX_SERVER_URL_LENGTH, UniqueNameAllocator } from './openApiLimits';
import { sanitizeDirectName } from './secretAllocator';

export interface PathParamValue {
  value: string;
  description?: string;
}

const HTTP_SCHEME_RE = /^https?:\/\//i;
const signatureCache = new WeakMap<object, string>();

export interface TopLevelServersResult {
  environments: OpenApiEnvironment[];
  topServerSignature: string;
  relativeServerCount: number;
  serversSkipped: number;
}

export type ServerOverrideResult =
  | { kind: 'top' }
  | { kind: 'override'; baseUrl: string }
  | { kind: 'relative' }
  | { kind: 'skipped' };

interface ExpandedServerUrl {
  baseUrl: string;
  previewUrl: string;
  variables: HttpVariable[];
}

function trimTrailingSlash(url: string): string {
  if (/^https?:\/\/$/i.test(url)) return url;
  return url.endsWith('/') ? url.slice(0, -1) : url;
}

function readServerVarDefault(varDef: Record<string, unknown>): string {
  if (varDef.default !== undefined) return readOpenApiScalar(varDef.default);
  if (Array.isArray(varDef.enum) && varDef.enum.length > 0) {
    return readOpenApiScalar(varDef.enum[0]);
  }
  return '';
}

function expandServerUrl(
  rawUrl: string,
  rawVariables: unknown,
  keepEnumVars: boolean,
  makeId: (prefix: string) => string
): ExpandedServerUrl | undefined {
  if (rawUrl.length > MAX_SERVER_URL_LENGTH) return undefined;
  const varsRecord = isPlainObject(rawVariables) ? rawVariables : undefined;
  const usedNames = new UniqueNameAllocator(['baseUrl']);
  const allocatedByRaw = new Map<string, string>();
  const variables: HttpVariable[] = [];
  let baseUrl = '';
  let previewUrl = '';
  let nextOpen = -1;
  let nextClose = -1;

  const append = (baseChunk: string, previewChunk: string): boolean => {
    if (
      baseUrl.length + baseChunk.length > MAX_SERVER_URL_LENGTH ||
      previewUrl.length + previewChunk.length > MAX_SERVER_URL_LENGTH
    ) {
      return false;
    }
    baseUrl += baseChunk;
    previewUrl += previewChunk;
    return true;
  };

  let i = 0;
  while (i < rawUrl.length) {
    const ch = rawUrl[i];
    if (ch === '{') {
      if (rawUrl[i + 1] === '{') {
        if (!append('%7B%7B', '%7B%7B')) return undefined;
        i += 2;
        continue;
      }
      if (nextClose < i + 1) nextClose = rawUrl.indexOf('}', i + 1);
      // Avoid rescanning to the end when no closing brace exists past `i`.
      if (nextClose === -1) {
        if (!append('%7B', '%7B')) return undefined;
        const rest = rawUrl.slice(i + 1);
        const safeRest = neutralizeUrlBraces(rest);
        if (!append(safeRest, safeRest)) return undefined;
        break;
      }
      if (nextOpen < i + 1) nextOpen = rawUrl.indexOf('{', i + 1);
      const isValidPlaceholder =
        (nextOpen === -1 || nextOpen > nextClose) && rawUrl[nextClose + 1] !== '}';
      if (isValidPlaceholder) {
        const rawName = rawUrl.slice(i + 1, nextClose);
        const varDef =
          varsRecord && !UNSAFE_KEYS.has(rawName) && Object.hasOwn(varsRecord, rawName)
            ? varsRecord[rawName]
            : undefined;
        if (isPlainObject(varDef)) {
          const defaultVal = readServerVarDefault(varDef);
          const safeDefault = neutralizeUrlBraces(defaultVal);
          const hasEnum = Array.isArray(varDef.enum) && varDef.enum.length > 0;
          if (keepEnumVars && hasEnum) {
            let varName = allocatedByRaw.get(rawName);
            if (varName === undefined) {
              varName = usedNames.allocate(sanitizeDirectName(rawName));
              allocatedByRaw.set(rawName, varName);
              const desc =
                typeof varDef.description === 'string' && varDef.description.trim() !== ''
                  ? neutralizeTemplateBraces(varDef.description.trim())
                  : undefined;
              variables.push({
                id: makeId('var'),
                name: varName,
                value: neutralizeTemplateBraces(defaultVal),
                ...(desc !== undefined ? { description: desc } : {})
              });
            }
            if (!append(`{{${varName}}}`, safeDefault)) return undefined;
          } else if (!append(safeDefault, safeDefault)) {
            return undefined;
          }
          i = nextClose + 1;
          continue;
        }
      }
      if (!append('%7B', '%7B')) return undefined;
      i++;
      continue;
    }
    if (ch === '}') {
      if (!append('%7D', '%7D')) return undefined;
      i++;
      continue;
    }
    if (!append(ch, ch)) return undefined;
    i++;
  }

  return {
    baseUrl: trimTrailingSlash(baseUrl.trim()),
    previewUrl: trimTrailingSlash(previewUrl.trim()),
    variables
  };
}

function parseHttpUrl(url: string): URL | undefined {
  if (!HTTP_SCHEME_RE.test(url)) return undefined;
  return URL.parse(url) ?? undefined;
}

function serverNameOf(server: Record<string, unknown>, parsedUrl: URL, index: number): string {
  if (typeof server.description === 'string' && server.description.trim() !== '') {
    return neutralizeTemplateBraces(server.description.trim());
  }
  if (parsedUrl.host !== '') return parsedUrl.host;
  return `Server ${index}`;
}

function serversSignature(rawServers: unknown): string {
  if (!Array.isArray(rawServers) || rawServers.length === 0) return '';
  const cached = signatureCache.get(rawServers);
  if (cached !== undefined) return cached;
  const urls: string[] = [];
  let validCount = 0;
  for (const entry of rawServers) {
    if (!isPlainObject(entry) || typeof entry.url !== 'string') continue;
    validCount++;
    if (urls.length < MAX_OPENAPI_SERVERS) {
      const expanded = expandServerUrl(entry.url, entry.variables, false, () => '');
      urls.push(expanded ? expanded.previewUrl : '__oversized__');
    }
  }
  const sig =
    validCount === 0
      ? ''
      : validCount > MAX_OPENAPI_SERVERS
        ? `${validCount}:${JSON.stringify(urls)}`
        : JSON.stringify(urls);
  signatureCache.set(rawServers, sig);
  return sig;
}

/** Converts top-level OpenAPI `servers` into Darang environments, capping at 50 environments. */
export function readTopLevelServers(
  rawServers: unknown,
  makeId: (prefix: string) => string
): TopLevelServersResult {
  const environments: OpenApiEnvironment[] = [];
  const envNames = new UniqueNameAllocator([], (base, suffix) => `${base} (${suffix})`);
  let relativeServerCount = 0;
  let serversSkipped = 0;

  if (Array.isArray(rawServers)) {
    let index = 0;
    for (const entry of rawServers) {
      if (!isPlainObject(entry) || typeof entry.url !== 'string') continue;
      if (environments.length >= MAX_OPENAPI_SERVERS) {
        serversSkipped++;
        continue;
      }
      index++;
      const expanded = expandServerUrl(entry.url, entry.variables, true, makeId);
      if (!expanded) {
        serversSkipped++;
        continue;
      }
      const parsedUrl = parseHttpUrl(expanded.previewUrl);
      if (!parsedUrl) {
        relativeServerCount++;
        continue;
      }
      const rawName = serverNameOf(entry, parsedUrl, index);
      environments.push({
        name: envNames.allocate(rawName),
        baseUrl: expanded.baseUrl,
        variables: expanded.variables
      });
    }
  }

  return {
    environments,
    topServerSignature: serversSignature(rawServers),
    relativeServerCount,
    serversSkipped
  };
}

/** Resolves path-item or operation `servers` when they differ from the top-level servers. */
export function resolveOperationServerOverride(
  opServers: unknown,
  pathServers: unknown,
  topServerSignature: string
): ServerOverrideResult {
  const effective =
    Array.isArray(opServers) && opServers.length > 0
      ? opServers
      : Array.isArray(pathServers) && pathServers.length > 0
        ? pathServers
        : undefined;
  if (!effective) return { kind: 'top' };

  const signature = serversSignature(effective);
  if (signature === '' || signature === topServerSignature) return { kind: 'top' };

  for (const entry of effective) {
    if (!isPlainObject(entry) || typeof entry.url !== 'string') continue;
    const expanded = expandServerUrl(entry.url, entry.variables, false, () => '');
    if (!expanded) return { kind: 'skipped' };
    if (!parseHttpUrl(expanded.previewUrl)) return { kind: 'relative' };
    return { kind: 'override', baseUrl: expanded.previewUrl };
  }
  return { kind: 'top' };
}

/** Builds `{{baseUrl}}/users/{{id}}` (or full override URL), allocating collision-free path variables. */
export function buildOpenApiPathUrl(
  basePrefix: string,
  rawPath: string,
  pathParams: ReadonlyMap<string, PathParamValue>,
  pathVarState: PathVarState
): string {
  const normalizedPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  let out = '';
  let nextOpen = -1;
  let nextClose = -1;
  let i = 0;

  while (i < normalizedPath.length) {
    const ch = normalizedPath[i];
    if (ch === '{') {
      if (normalizedPath[i + 1] === '{') {
        out += '%7B%7B';
        i += 2;
        continue;
      }
      if (nextClose < i + 1) nextClose = normalizedPath.indexOf('}', i + 1);
      if (nextClose === -1) {
        out += '%7B' + neutralizeUrlBraces(normalizedPath.slice(i + 1));
        break;
      }
      if (nextOpen < i + 1) nextOpen = normalizedPath.indexOf('{', i + 1);
      const isValidParam =
        nextClose > i + 1 &&
        (nextOpen === -1 || nextOpen > nextClose) &&
        normalizedPath[nextClose + 1] !== '}';
      if (isValidParam) {
        const rawName = normalizedPath.slice(i + 1, nextClose);
        const paramInfo = pathParams.get(rawName);
        const baseName = sanitizeDirectName(rawName);
        const allocated = resolvePathVar(
          pathVarState,
          baseName,
          paramInfo?.value ?? '',
          paramInfo?.description
        );
        out += `{{${allocated}}}`;
        i = nextClose + 1;
        continue;
      }
      out += '%7B';
      i++;
      continue;
    }
    if (ch === '}' && normalizedPath[i + 1] === '}') {
      out += '%7D%7D';
      i += 2;
      continue;
    }
    out += neutralizeUrlBraces(ch);
    i++;
  }
  return `${basePrefix}${out}`;
}
