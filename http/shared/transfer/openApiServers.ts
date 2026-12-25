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
import { MAX_OPENAPI_SERVERS, UniqueNameAllocator } from './openApiLimits';
import { sanitizeDirectName } from './secretAllocator';

export interface PathParamValue {
  value: string;
  description?: string;
}

const HTTP_SCHEME_RE = /^https?:\/\//i;

export interface TopLevelServersResult {
  environments: OpenApiEnvironment[];
  topServerSignature: string;
  relativeServerCount: number;
  serversSkipped: number;
}

export type ServerOverrideResult =
  { kind: 'top' } | { kind: 'override'; baseUrl: string } | { kind: 'relative' };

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
): ExpandedServerUrl {
  const varsRecord = isPlainObject(rawVariables) ? rawVariables : undefined;
  const usedNames = new UniqueNameAllocator(['baseUrl']);
  const allocatedByRaw = new Map<string, string>();
  const variables: HttpVariable[] = [];
  let baseUrl = '';
  let previewUrl = '';

  let i = 0;
  while (i < rawUrl.length) {
    const ch = rawUrl[i];
    if (ch === '{') {
      if (rawUrl[i + 1] === '{') {
        baseUrl += '%7B%7B';
        previewUrl += '%7B%7B';
        i += 2;
        continue;
      }
      const close = rawUrl.indexOf('}', i + 1);
      const nextOpen = rawUrl.indexOf('{', i + 1);
      const isValidPlaceholder =
        close !== -1 && (nextOpen === -1 || nextOpen > close) && rawUrl[close + 1] !== '}';
      if (isValidPlaceholder) {
        const rawName = rawUrl.slice(i + 1, close);
        const varDef =
          varsRecord && !UNSAFE_KEYS.has(rawName) && Object.hasOwn(varsRecord, rawName)
            ? varsRecord[rawName]
            : undefined;
        if (isPlainObject(varDef)) {
          const defaultVal = readServerVarDefault(varDef);
          const safeDefault = neutralizeUrlBraces(defaultVal);
          const hasEnum = Array.isArray(varDef.enum) && varDef.enum.length > 0;
          previewUrl += safeDefault;
          if (keepEnumVars && hasEnum) {
            let varName = allocatedByRaw.get(rawName);
            if (varName === undefined) {
              varName = usedNames.allocate(sanitizeDirectName(rawName));
              allocatedByRaw.set(rawName, varName);
              const desc =
                typeof varDef.description === 'string' && varDef.description.trim() !== ''
                  ? varDef.description.trim()
                  : undefined;
              variables.push({
                id: makeId('var'),
                name: varName,
                value: neutralizeTemplateBraces(defaultVal),
                ...(desc !== undefined ? { description: desc } : {})
              });
            }
            baseUrl += `{{${varName}}}`;
          } else {
            baseUrl += safeDefault;
          }
          i = close + 1;
          continue;
        }
      }
      baseUrl += '%7B';
      previewUrl += '%7B';
      i++;
      continue;
    }
    if (ch === '}') {
      baseUrl += '%7D';
      previewUrl += '%7D';
      i++;
      continue;
    }
    baseUrl += ch;
    previewUrl += ch;
    i++;
  }

  return {
    baseUrl: trimTrailingSlash(baseUrl.trim()),
    previewUrl: trimTrailingSlash(previewUrl.trim()),
    variables
  };
}

function isAbsoluteHttpUrl(url: string): boolean {
  if (!HTTP_SCHEME_RE.test(url)) return false;
  return URL.canParse(url);
}

function serverNameOf(server: Record<string, unknown>, previewUrl: string, index: number): string {
  if (typeof server.description === 'string' && server.description.trim() !== '') {
    return server.description.trim();
  }
  try {
    const parsed = new URL(previewUrl);
    if (parsed.host !== '') return parsed.host;
  } catch {
    // Fall through to generic numbered name when host cannot be parsed.
  }
  return `Server ${index}`;
}

function serversSignature(rawServers: unknown): string {
  if (!Array.isArray(rawServers) || rawServers.length === 0) return '';
  const urls: string[] = [];
  let validCount = 0;
  for (const entry of rawServers) {
    if (!isPlainObject(entry) || typeof entry.url !== 'string') continue;
    validCount++;
    if (urls.length < MAX_OPENAPI_SERVERS) {
      const expanded = expandServerUrl(entry.url, entry.variables, false, () => '');
      urls.push(expanded.previewUrl);
    }
  }
  if (validCount === 0) return '';
  return validCount > MAX_OPENAPI_SERVERS
    ? `${validCount}:${JSON.stringify(urls)}`
    : JSON.stringify(urls);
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
      if (!isAbsoluteHttpUrl(expanded.previewUrl)) {
        relativeServerCount++;
        continue;
      }
      const rawName = serverNameOf(entry, expanded.previewUrl, index);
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
    if (!isAbsoluteHttpUrl(expanded.previewUrl)) return { kind: 'relative' };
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
  let i = 0;
  while (i < normalizedPath.length) {
    const ch = normalizedPath[i];
    if (ch === '{') {
      if (normalizedPath[i + 1] === '{') {
        out += '%7B%7B';
        i += 2;
        continue;
      }
      const close = normalizedPath.indexOf('}', i + 1);
      const nextOpen = normalizedPath.indexOf('{', i + 1);
      const isValidParam =
        close !== -1 &&
        close > i + 1 &&
        (nextOpen === -1 || nextOpen > close) &&
        normalizedPath[close + 1] !== '}';
      if (isValidParam) {
        const rawName = normalizedPath.slice(i + 1, close);
        const paramInfo = pathParams.get(rawName);
        const baseName = sanitizeDirectName(rawName);
        const allocated = resolvePathVar(
          pathVarState,
          baseName,
          paramInfo?.value ?? '',
          paramInfo?.description
        );
        out += `{{${allocated}}}`;
        i = close + 1;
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
