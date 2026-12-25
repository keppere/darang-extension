import type { HttpAuth, HttpField } from '@ext/http/shared/collection.types';
import type { SecretValue } from '@ext/http/shared/environment';
import { UNSAFE_KEYS } from './bounds';
import { isPlainObject } from './openApiDocument';
import { MAX_REQUIREMENT_SCHEMES, UniqueNameAllocator } from './openApiLimits';
import type { OpenApiRefResolver } from './openApiRefs';
import {
  collectRequestedScopes,
  joinBoundedScopes,
  parseAllSecuritySchemes,
  type ApiKeyScheme,
  type ParsedSecurityScheme
} from './openApiSecuritySchemes';
import { secretRef, toVariableName } from './secretAllocator';

const GENERIC_BEARER_NAMES = new Set([
  'bearer',
  'bearerauth',
  'http',
  'httpauth',
  'auth',
  'default'
]);

export interface ExtraSecurityCredential {
  placement: 'header' | 'query';
  name: string;
  value: string;
}

export interface ResolvedOperationSecurity {
  auth: HttpAuth;
  extraCredentials: readonly ExtraSecurityCredential[];
}

export interface OpenApiSecurityContext {
  collectionAuth?: HttpAuth;
  resolveOperationSecurity(opSecurity: unknown): ResolvedOperationSecurity;
  getPlaceholderSecrets(): SecretValue[];
  getAllocatedSecretNames(): ReadonlySet<string>;
  getUnsupportedSchemes(): ReadonlyMap<string, number>;
  getDroppedSchemes(): ReadonlyMap<string, number>;
}

interface SchemeAllocator {
  names: UniqueNameAllocator;
  placeholders: SecretValue[];
  basicCount: number;
  oauthCount: number;
  scopesByScheme: Map<string, Set<string>>;
}

function allocatePlaceholder(alloc: SchemeAllocator, preferred: string, fallback: string): string {
  const name = alloc.names.allocate(toVariableName(preferred, fallback));
  alloc.placeholders.push({ name, value: '' });
  return name;
}

function buildSchemeAuth(
  scheme: Exclude<ParsedSecurityScheme, { kind: 'unsupported' }>,
  alloc: SchemeAllocator
): HttpAuth {
  switch (scheme.kind) {
    case 'basic': {
      const prefix = alloc.basicCount === 1 ? 'basic' : toVariableName(scheme.key, 'basic');
      const user = allocatePlaceholder(alloc, `${prefix}_username`, 'basicUsername');
      const pass = allocatePlaceholder(alloc, `${prefix}_password`, 'basicPassword');
      return { kind: 'basic', username: secretRef(user), password: secretRef(pass) };
    }
    case 'bearer': {
      const normalized = scheme.key.toLowerCase().replace(/[^a-z0-9]/g, '');
      const preferred = GENERIC_BEARER_NAMES.has(normalized) ? 'apiToken' : scheme.key;
      const tok = allocatePlaceholder(alloc, preferred, 'apiToken');
      return { kind: 'bearer', token: secretRef(tok) };
    }
    case 'api-key': {
      const val = allocatePlaceholder(alloc, scheme.name || scheme.key, 'apiKey');
      return {
        kind: 'api-key',
        placement: scheme.placement,
        name: scheme.name,
        value: secretRef(val)
      };
    }
    case 'oauth2': {
      const prefix = alloc.oauthCount === 1 ? 'oauth' : toVariableName(scheme.key, 'oauth');
      const clientId = allocatePlaceholder(alloc, `${prefix}_client_id`, 'oauthClientId');
      const clientSecret = allocatePlaceholder(
        alloc,
        `${prefix}_client_secret`,
        'oauthClientSecret'
      );
      const requested = alloc.scopesByScheme.get(scheme.key);
      const scope = joinBoundedScopes(
        requested && requested.size > 0 ? requested : scheme.definedScopes
      );
      return {
        kind: 'oauth2',
        grant: scheme.grant,
        authorizationUrl: scheme.authorizationUrl,
        tokenUrl: scheme.tokenUrl,
        clientId: secretRef(clientId),
        clientSecret: secretRef(clientSecret),
        scope
      };
    }
    default:
      return scheme satisfies never;
  }
}

function isSameAuth(a: HttpAuth | undefined, b: HttpAuth | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

interface RequirementCandidate {
  primaryKey: string;
  extraApiKeys: ApiKeyScheme[];
  droppedKeys: string[];
}

function inspectRequirementEntry(
  entry: Record<string, unknown>,
  schemes: ReadonlyMap<string, ParsedSecurityScheme>
):
  | { kind: 'empty' }
  | { kind: 'unsupported'; labels: string[]; missingKeys: string[] }
  | { kind: 'candidate'; candidate: RequirementCandidate } {
  const keys = Object.keys(entry).filter(k => !UNSAFE_KEYS.has(k) && Object.hasOwn(entry, k));
  if (keys.length === 0) return { kind: 'empty' };

  const nonApiKeys: Exclude<ParsedSecurityScheme, { kind: 'unsupported' } | ApiKeyScheme>[] = [];
  const apiKeys: ApiKeyScheme[] = [];
  const droppedKeys: string[] = [];
  const unsupportedLabels: string[] = [];
  const missingKeys: string[] = [];

  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (i >= MAX_REQUIREMENT_SCHEMES) {
      droppedKeys.push(key);
      continue;
    }
    const parsed = schemes.get(key);
    if (!parsed) {
      droppedKeys.push(key);
      missingKeys.push(key);
    } else if (parsed.kind === 'unsupported') {
      droppedKeys.push(key);
      unsupportedLabels.push(parsed.label);
    } else if (parsed.kind === 'api-key') {
      apiKeys.push(parsed);
    } else {
      nonApiKeys.push(parsed);
    }
  }

  if (nonApiKeys.length === 0 && apiKeys.length === 0) {
    return { kind: 'unsupported', labels: unsupportedLabels, missingKeys };
  }
  const primary = nonApiKeys[0] ?? apiKeys[0];
  const extraApiKeys = nonApiKeys.length > 0 ? apiKeys : apiKeys.slice(1);
  for (let i = 1; i < nonApiKeys.length; i++) droppedKeys.push(nonApiKeys[i].key);
  return {
    kind: 'candidate',
    candidate: { primaryKey: primary.key, extraApiKeys, droppedKeys }
  };
}

interface SecurityRuntime {
  schemes: ReadonlyMap<string, ParsedSecurityScheme>;
  alloc: SchemeAllocator;
  authBySchemeKey: Map<string, HttpAuth>;
  unsupportedCounts: Map<string, number>;
  droppedCounts: Map<string, number>;
}

function materializeAuth(runtime: SecurityRuntime, schemeKey: string): HttpAuth | undefined {
  const cached = runtime.authBySchemeKey.get(schemeKey);
  if (cached) return cached;
  const scheme = runtime.schemes.get(schemeKey);
  if (!scheme || scheme.kind === 'unsupported') return undefined;
  const built = buildSchemeAuth(scheme, runtime.alloc);
  runtime.authBySchemeKey.set(schemeKey, built);
  return built;
}

function materializeCandidate(
  runtime: SecurityRuntime,
  candidate: RequirementCandidate
): ResolvedOperationSecurity {
  const auth = materializeAuth(runtime, candidate.primaryKey) ?? { kind: 'none' };
  const extraCredentials: ExtraSecurityCredential[] = [];
  for (const extra of candidate.extraApiKeys) {
    const built = materializeAuth(runtime, extra.key);
    if (built?.kind === 'api-key') {
      extraCredentials.push({
        placement: extra.placement,
        name: extra.name,
        value: built.value
      });
    }
  }
  for (const dropped of candidate.droppedKeys) {
    runtime.droppedCounts.set(dropped, (runtime.droppedCounts.get(dropped) ?? 0) + 1);
  }
  return { auth, extraCredentials };
}

function resolveRequirementList(
  runtime: SecurityRuntime,
  security: unknown
): ResolvedOperationSecurity | undefined {
  if (!Array.isArray(security)) return undefined;
  if (security.length === 0) return { auth: { kind: 'none' }, extraCredentials: [] };

  let sawEmptyAlternative = false;
  let partialCandidate: RequirementCandidate | undefined;
  const unsupportedInList: string[] = [];
  const missingInList: string[] = [];

  for (const entry of security) {
    if (!isPlainObject(entry)) continue;
    const inspected = inspectRequirementEntry(entry, runtime.schemes);
    if (inspected.kind === 'empty') {
      sawEmptyAlternative = true;
    } else if (inspected.kind === 'unsupported') {
      unsupportedInList.push(...inspected.labels);
      missingInList.push(...inspected.missingKeys);
    } else if (inspected.candidate.droppedKeys.length === 0) {
      return materializeCandidate(runtime, inspected.candidate);
    } else if (!partialCandidate) {
      partialCandidate = inspected.candidate;
    }
  }

  if (partialCandidate) return materializeCandidate(runtime, partialCandidate);
  for (const label of new Set(unsupportedInList)) {
    runtime.unsupportedCounts.set(label, (runtime.unsupportedCounts.get(label) ?? 0) + 1);
  }
  for (const missing of new Set(missingInList)) {
    runtime.droppedCounts.set(missing, (runtime.droppedCounts.get(missing) ?? 0) + 1);
  }
  return sawEmptyAlternative ? { auth: { kind: 'none' }, extraCredentials: [] } : undefined;
}

/** Parses `securitySchemes`, collects OAuth2 scope unions, and resolves collection/operation auth. */
export function createOpenApiSecurity(
  root: Record<string, unknown>,
  allOperationSecurities: readonly unknown[],
  resolver: OpenApiRefResolver
): OpenApiSecurityContext {
  const schemes = parseAllSecuritySchemes(root, resolver);
  const scopesByScheme = new Map<string, Set<string>>();
  collectRequestedScopes(root.security, scopesByScheme);
  for (const opSec of allOperationSecurities) collectRequestedScopes(opSec, scopesByScheme);

  let basicCount = 0;
  let oauthCount = 0;
  for (const s of schemes.values()) {
    if (s.kind === 'basic') basicCount++;
    else if (s.kind === 'oauth2') oauthCount++;
  }

  const runtime: SecurityRuntime = {
    schemes,
    alloc: {
      names: new UniqueNameAllocator(['baseUrl']),
      placeholders: [],
      basicCount,
      oauthCount,
      scopesByScheme
    },
    authBySchemeKey: new Map(),
    unsupportedCounts: new Map(),
    droppedCounts: new Map()
  };

  const collectionResolved = resolveRequirementList(runtime, root.security);
  const collectionAuth = collectionResolved?.auth;
  const collectionExtras = collectionResolved?.extraCredentials ?? [];

  const resolveOperationSecurity = (opSecurity: unknown): ResolvedOperationSecurity => {
    if (opSecurity === undefined || !Array.isArray(opSecurity)) {
      return { auth: { kind: 'inherit' }, extraCredentials: collectionExtras };
    }
    if (opSecurity.length === 0) {
      return { auth: { kind: 'none' }, extraCredentials: [] };
    }
    const resolved = resolveRequirementList(runtime, opSecurity);
    if (!resolved) {
      return {
        auth: collectionAuth ? { kind: 'none' } : { kind: 'inherit' },
        extraCredentials: []
      };
    }
    return {
      auth: isSameAuth(resolved.auth, collectionAuth) ? { kind: 'inherit' } : resolved.auth,
      extraCredentials: resolved.extraCredentials
    };
  };

  return {
    collectionAuth,
    resolveOperationSecurity,
    getPlaceholderSecrets: () => runtime.alloc.placeholders,
    getAllocatedSecretNames: () => runtime.alloc.names.values(),
    getUnsupportedSchemes: () => runtime.unsupportedCounts,
    getDroppedSchemes: () => runtime.droppedCounts
  };
}

/** Appends extra API-key credentials within the remaining field budget without duplicating fields. */
export function appendExtraSecurityCredentials(
  headers: HttpField[],
  params: HttpField[],
  extras: readonly ExtraSecurityCredential[],
  makeId: (prefix: string) => string,
  remainingBudget = Number.POSITIVE_INFINITY
): { added: number; skipped: number } {
  if (extras.length === 0) return { added: 0, skipped: 0 };
  const existingHeaders = new Set<string>(headers.map(h => h.name.trim().toLowerCase()));
  const existingParams = new Set<string>(params.map(p => p.name));
  let added = 0;
  let skipped = 0;

  for (const cred of extras) {
    if (cred.placement === 'header') {
      const target = cred.name.trim().toLowerCase();
      if (existingHeaders.has(target)) continue;
      if (added >= remainingBudget) {
        skipped++;
        continue;
      }
      existingHeaders.add(target);
      headers.push({ id: makeId('hdr'), name: cred.name, value: cred.value });
      added++;
    } else {
      if (existingParams.has(cred.name)) continue;
      if (added >= remainingBudget) {
        skipped++;
        continue;
      }
      existingParams.add(cred.name);
      params.push({ id: makeId('param'), name: cred.name, value: cred.value });
      added++;
    }
  }
  return { added, skipped };
}
