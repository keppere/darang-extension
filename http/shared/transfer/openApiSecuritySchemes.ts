import { UNSAFE_KEYS } from './bounds';
import { isPlainObject, neutralizeTemplateBraces } from './openApiDocument';
import type { OpenApiRefResolver } from './openApiRefs';

export const MAX_OAUTH_SCOPES = 100;
const MAX_OAUTH_SCOPE_CHARS = 2_000;
const MAX_SCHEME_LABEL_CHARS = 64;
const MAX_FLOW_LABELS = 5;

export interface ApiKeyScheme {
  kind: 'api-key';
  key: string;
  placement: 'header' | 'query';
  name: string;
}

export type ParsedSecurityScheme =
  | { kind: 'basic'; key: string }
  | { kind: 'bearer'; key: string }
  | ApiKeyScheme
  | {
      kind: 'oauth2';
      key: string;
      grant: 'authorization-code' | 'client-credentials';
      authorizationUrl: string;
      tokenUrl: string;
      definedScopes: string[];
    }
  | { kind: 'unsupported'; label: string };

const boundLabel = (raw: string): string =>
  neutralizeTemplateBraces(raw.slice(0, MAX_SCHEME_LABEL_CHARS));

function normalizeScope(raw: string): string {
  return neutralizeTemplateBraces(raw.trim().replace(/\s+/g, ''));
}

function readFlowScopes(rawScopes: unknown): string[] {
  if (!isPlainObject(rawScopes)) return [];
  const scopes: string[] = [];
  for (const key of Object.keys(rawScopes)) {
    if (scopes.length >= MAX_OAUTH_SCOPES) break;
    if (UNSAFE_KEYS.has(key) || !Object.hasOwn(rawScopes, key)) continue;
    const clean = normalizeScope(key);
    if (clean !== '') scopes.push(clean);
  }
  return scopes;
}

function parseOAuth2Scheme(key: string, scheme: Record<string, unknown>): ParsedSecurityScheme {
  const flows = isPlainObject(scheme.flows) ? scheme.flows : undefined;
  if (flows && isPlainObject(flows.authorizationCode)) {
    const flow = flows.authorizationCode;
    return {
      kind: 'oauth2',
      key,
      grant: 'authorization-code',
      authorizationUrl:
        typeof flow.authorizationUrl === 'string'
          ? neutralizeTemplateBraces(flow.authorizationUrl.trim())
          : '',
      tokenUrl:
        typeof flow.tokenUrl === 'string' ? neutralizeTemplateBraces(flow.tokenUrl.trim()) : '',
      definedScopes: readFlowScopes(flow.scopes)
    };
  }
  if (flows && isPlainObject(flows.clientCredentials)) {
    const flow = flows.clientCredentials;
    return {
      kind: 'oauth2',
      key,
      grant: 'client-credentials',
      authorizationUrl: '',
      tokenUrl:
        typeof flow.tokenUrl === 'string' ? neutralizeTemplateBraces(flow.tokenUrl.trim()) : '',
      definedScopes: readFlowScopes(flow.scopes)
    };
  }
  const flowNames = flows
    ? Object.keys(flows)
        .filter(k => !UNSAFE_KEYS.has(k) && Object.hasOwn(flows, k))
        .slice(0, MAX_FLOW_LABELS)
        .map(k => boundLabel(k))
    : [];
  const suffix = flowNames.length > 0 ? ` (${flowNames.join(', ')})` : '';
  return { kind: 'unsupported', label: `oauth2${suffix}`.slice(0, MAX_SCHEME_LABEL_CHARS) };
}

function parseSecurityScheme(
  key: string,
  raw: unknown,
  resolver: OpenApiRefResolver
): ParsedSecurityScheme {
  const resolved = resolver.resolveObject(raw);
  if (!resolved) return { kind: 'unsupported', label: boundLabel(key) };
  const scheme = resolved.record;
  const type = typeof scheme.type === 'string' ? scheme.type : '';

  if (type === 'http') {
    const httpScheme = typeof scheme.scheme === 'string' ? scheme.scheme.trim().toLowerCase() : '';
    if (httpScheme === 'basic') return { kind: 'basic', key };
    if (httpScheme === 'bearer') return { kind: 'bearer', key };
    return {
      kind: 'unsupported',
      label: httpScheme ? boundLabel(`http ${httpScheme}`) : 'http'
    };
  }
  if (type === 'apiKey') {
    const loc = typeof scheme.in === 'string' ? scheme.in : '';
    const name =
      typeof scheme.name === 'string' ? neutralizeTemplateBraces(scheme.name.trim()) : '';
    if ((loc === 'header' || loc === 'query') && name !== '') {
      return { kind: 'api-key', key, placement: loc, name };
    }
    return { kind: 'unsupported', label: loc ? boundLabel(`apiKey (${loc})`) : 'apiKey' };
  }
  if (type === 'oauth2') return parseOAuth2Scheme(key, scheme);
  return { kind: 'unsupported', label: boundLabel(type || key) };
}

/** Parses all entries in `components.securitySchemes` into normalized scheme records. */
export function parseAllSecuritySchemes(
  root: Record<string, unknown>,
  resolver: OpenApiRefResolver
): Map<string, ParsedSecurityScheme> {
  const schemes = new Map<string, ParsedSecurityScheme>();
  const rawComponents = isPlainObject(root.components) ? root.components : undefined;
  const rawSchemes =
    rawComponents && isPlainObject(rawComponents.securitySchemes)
      ? rawComponents.securitySchemes
      : undefined;
  if (!rawSchemes) return schemes;
  for (const key of Object.keys(rawSchemes)) {
    if (UNSAFE_KEYS.has(key) || !Object.hasOwn(rawSchemes, key)) continue;
    schemes.set(key, parseSecurityScheme(key, rawSchemes[key], resolver));
  }
  return schemes;
}

/** Joins unique OAuth2 scopes within count and character bounds. */
export function joinBoundedScopes(scopes: Iterable<string>): string {
  const seen = new Set<string>();
  const kept: string[] = [];
  let length = 0;
  for (const raw of scopes) {
    if (seen.size >= MAX_OAUTH_SCOPES) break;
    const clean = normalizeScope(raw);
    if (clean === '' || seen.has(clean)) continue;
    const added = kept.length === 0 ? clean.length : clean.length + 1;
    if (length + added > MAX_OAUTH_SCOPE_CHARS) break;
    seen.add(clean);
    kept.push(clean);
    length += added;
  }
  return kept.join(' ');
}

/** Collects deduplicated non-empty OAuth2 scopes across top-level and operation `security` entries. */
export function collectRequestedScopes(
  securityList: unknown,
  scopesByScheme: Map<string, Set<string>>
): void {
  if (!Array.isArray(securityList)) return;
  for (const req of securityList) {
    if (!isPlainObject(req)) continue;
    for (const key of Object.keys(req)) {
      if (UNSAFE_KEYS.has(key) || !Object.hasOwn(req, key)) continue;
      const list = req[key];
      if (!Array.isArray(list)) continue;
      let bucket = scopesByScheme.get(key);
      if (!bucket) {
        bucket = new Set();
        scopesByScheme.set(key, bucket);
      }
      for (const item of list) {
        if (bucket.size >= MAX_OAUTH_SCOPES) break;
        if (typeof item !== 'string') continue;
        const clean = normalizeScope(item);
        if (clean !== '') bucket.add(clean);
      }
    }
  }
}
