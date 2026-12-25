import { isRecord } from '@shared/utils/guards';
import type {
  HttpAuth,
  HttpCollection,
  HttpField,
  HttpItem,
  HttpRequestTemplate,
  HttpVariable
} from '@ext/http/shared/collection.types';
import type { SecretValue } from '@ext/http/shared/environment';
import { holdsLiteralCredential } from '@ext/http/shared/headers';
import { hasLiteralText } from '@ext/http/shared/variables';
import { moveUnsupportedAuthSecrets } from './moveUnsupportedAuth';

export interface MovedCollectionSecrets {
  collection: HttpCollection;
  secrets: SecretValue[];
  disabledSecretsSkipped: number;
}

export interface MovedRequestSecrets {
  request: HttpRequestTemplate;
  secrets: SecretValue[];
}

export interface MoveSecretsOptions {
  secretVariableIds?: ReadonlySet<string>;
}

const CREDENTIAL_QUERY_PARAMS = new Set([
  'apikey',
  'xapikey',
  'apitoken',
  'apisecret',
  'appsecret',
  'accesstoken',
  'authtoken',
  'bearertoken',
  'clientsecret',
  'csrftoken',
  'xsrftoken',
  'idtoken',
  'oauthtoken',
  'passwd',
  'password',
  'passphrase',
  'privatetoken',
  'pwd',
  'refreshtoken',
  'secret',
  'secretkey',
  'sessiontoken',
  'sharedsecret',
  'signature',
  'subscriptionkey',
  'ocpapimsubscriptionkey',
  'token',
  'webhooksecret',
  'xamzcredential',
  'xamzsecuritytoken',
  'xamzsignature',
  'xgoogapikey',
  'xgoogcredential',
  'xgoogsignature',
  'xfunctionskey',
  'authorization'
]);

/** Matches `https://user:password@host` linearly, matching `literalSecrets.ts`. */
const URL_PASSWORD = /^([^/?#\\]*:\/\/[^/?#\\:]*:)([^/?#\\]*)(@.*)$/;
const AUTH_SCHEME = /^([A-Za-z][\w-]*)(\s+)([\s\S]+)$/;

export function isCredentialQueryParam(name: string): boolean {
  const normalized = name.trim().toLowerCase().replace(/[-_]/g, '');
  return CREDENTIAL_QUERY_PARAMS.has(normalized);
}

/** Converts an arbitrary label (header name, query key, etc.) to a safe variable identifier. */
export function toVariableName(raw: string, fallback = 'secret'): string {
  const parts = raw
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  if (parts.length === 0) return fallback;
  const camel = parts
    .map((part, index) => {
      const lower = part.toLowerCase();
      return index === 0 ? lower : lower[0].toUpperCase() + lower.slice(1);
    })
    .join('');
  // Leading digits or `$` (reserved for built-ins) are avoided by prefixing.
  const safe = /^[A-Za-z_]/.test(camel) ? camel : `secret_${camel}`;
  return safe.slice(0, 64);
}

class SecretAllocator {
  private readonly reserved: Set<string>;
  private readonly byName = new Map<string, string>();
  private readonly byValue = new Map<string, string>();
  readonly secrets: SecretValue[] = [];

  constructor(reservedNames: Iterable<string>) {
    this.reserved = new Set(reservedNames);
  }

  allocate(preferredName: string, value: string, preserveRawName = false): string {
    const existing = this.byValue.get(value);
    if (existing !== undefined) return existing;

    const base = preserveRawName
      ? sanitizeDirectName(preferredName)
      : toVariableName(preferredName);
    let candidate = base;
    let suffix = 2;
    while (
      this.reserved.has(candidate) ||
      (this.byName.has(candidate) && this.byName.get(candidate) !== value)
    ) {
      candidate = `${base}_${suffix}`;
      suffix++;
    }
    this.byName.set(candidate, value);
    this.byValue.set(value, candidate);
    this.secrets.push({ name: candidate, value });
    return candidate;
  }
}

function sanitizeDirectName(raw: string): string {
  const trimmed = raw.trim().replace(/[{} \t\r\n]/g, '');
  if (trimmed === '' || trimmed.startsWith('$')) return toVariableName(raw);
  return trimmed.slice(0, 100);
}

const ref = (name: string): string => `{{${name}}}`;

function moveAuthSecrets(
  auth: HttpAuth | undefined,
  allocator: SecretAllocator
): HttpAuth | undefined {
  if (!auth) return undefined;
  switch (auth.kind) {
    case 'basic':
      if (!hasLiteralText(auth.password)) return auth;
      return { ...auth, password: ref(allocator.allocate('basicPassword', auth.password)) };
    case 'bearer':
      if (!hasLiteralText(auth.token)) return auth;
      return { ...auth, token: ref(allocator.allocate('bearerToken', auth.token)) };
    case 'api-key':
      if (!hasLiteralText(auth.value)) return auth;
      return {
        ...auth,
        value: ref(allocator.allocate(auth.name || 'apiKey', auth.value))
      };
    case 'oauth2':
      if (!hasLiteralText(auth.clientSecret)) return auth;
      return {
        ...auth,
        clientSecret: ref(allocator.allocate('oauthClientSecret', auth.clientSecret))
      };
    case 'unsupported':
      return {
        ...auth,
        original: moveUnsupportedAuthSecrets(auth.original, (name, value) =>
          allocator.allocate(name, value)
        )
      };
    case 'none':
    case 'inherit':
      return auth;
    default:
      return auth satisfies never;
  }
}

function moveCookieHeaderValue(value: string, allocator: SecretAllocator): string {
  return value
    .split(';')
    .map(part => {
      const equals = part.indexOf('=');
      if (equals === -1) {
        if (!hasLiteralText(part)) return part;
        const lead = part.match(/^\s*/)?.[0] ?? '';
        return `${lead}${ref(allocator.allocate('cookie', part.trim()))}`;
      }
      const keyPart = part.slice(0, equals);
      const valPart = part.slice(equals + 1);
      if (!hasLiteralText(valPart)) return part;
      const name = toVariableName(`cookie_${keyPart.trim()}`, 'cookie');
      return `${keyPart}=${ref(allocator.allocate(name, valPart.trim()))}`;
    })
    .join(';');
}

function moveHeaderSecret(header: HttpField, allocator: SecretAllocator): HttpField {
  if (!holdsLiteralCredential(header)) return header;
  const lower = header.name.trim().toLowerCase();
  if (lower === 'cookie') {
    return { ...header, value: moveCookieHeaderValue(header.value, allocator) };
  }
  if (lower === 'authorization' || lower === 'proxy-authorization') {
    const match = AUTH_SCHEME.exec(header.value.trim());
    if (match) {
      const [, scheme, space, credential] = match;
      const baseName = `${scheme.toLowerCase()}Token`;
      return {
        ...header,
        value: `${scheme}${space}${ref(allocator.allocate(baseName, credential))}`
      };
    }
  }
  return { ...header, value: ref(allocator.allocate(header.name, header.value.trim())) };
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function moveUrlSecrets(url: string, allocator: SecretAllocator): string {
  let next = url;
  const trimmed = next.trim();
  const pwMatch = URL_PASSWORD.exec(trimmed);
  if (pwMatch && hasLiteralText(pwMatch[2])) {
    const secretName = allocator.allocate('urlPassword', safeDecode(pwMatch[2]));
    next = `${pwMatch[1]}${ref(secretName)}${pwMatch[3]}`;
  }

  const queryStart = next.indexOf('?');
  if (queryStart === -1) return next;
  const hashStart = next.indexOf('#', queryStart);
  const query =
    hashStart === -1 ? next.slice(queryStart + 1) : next.slice(queryStart + 1, hashStart);
  const tail = hashStart === -1 ? '' : next.slice(hashStart);
  const updatedQuery = query
    .split('&')
    .map(pair => {
      const eq = pair.indexOf('=');
      if (eq === -1) return pair;
      const key = pair.slice(0, eq);
      const val = pair.slice(eq + 1);
      if (!isCredentialQueryParam(safeDecode(key)) || !hasLiteralText(val)) return pair;
      const secretName = allocator.allocate(safeDecode(key), safeDecode(val));
      return `${key}=${ref(secretName)}`;
    })
    .join('&');
  return `${next.slice(0, queryStart + 1)}${updatedQuery}${tail}`;
}

function moveParamSecret(param: HttpField, allocator: SecretAllocator): HttpField {
  if (!isCredentialQueryParam(param.name) || !hasLiteralText(param.value)) return param;
  return { ...param, value: ref(allocator.allocate(param.name, param.value)) };
}

function moveRequestWithAllocator(
  request: HttpRequestTemplate,
  allocator: SecretAllocator
): HttpRequestTemplate {
  return {
    ...request,
    url: moveUrlSecrets(request.url, allocator),
    params: request.params.map(param => moveParamSecret(param, allocator)),
    headers: request.headers.map(header => moveHeaderSecret(header, allocator)),
    auth: moveAuthSecrets(request.auth, allocator)
  };
}

function isVariableMarkedSecret(
  variable: HttpVariable,
  secretVariableIds?: ReadonlySet<string>
): boolean {
  if (secretVariableIds?.has(variable.id)) return true;
  return isRecord(variable) && variable.type === 'secret';
}

function moveVariableSecrets(
  variables: readonly HttpVariable[],
  secretVariableIds: ReadonlySet<string> | undefined,
  allocator: SecretAllocator
): { variables: HttpVariable[]; disabledSecretsSkipped: number } {
  const kept: HttpVariable[] = [];
  let disabledSecretsSkipped = 0;
  for (const variable of variables) {
    if (!isVariableMarkedSecret(variable, secretVariableIds)) {
      kept.push(variable);
      continue;
    }
    if (!hasLiteralText(variable.value)) {
      kept.push({
        id: variable.id,
        name: variable.name,
        value: variable.value,
        ...(variable.enabled === false ? { enabled: false } : {}),
        ...(variable.description !== undefined ? { description: variable.description } : {})
      });
      continue;
    }
    // Disabled secret variables are dropped so their literal values are never stored in plain text.
    if (variable.enabled === false) {
      disabledSecretsSkipped++;
      continue;
    }
    const allocated = allocator.allocate(variable.name, variable.value, true);
    if (allocated !== variable.name.trim()) {
      kept.push({
        id: variable.id,
        name: variable.name,
        value: ref(allocated),
        ...(variable.description !== undefined ? { description: variable.description } : {})
      });
    }
  }
  return { variables: kept, disabledSecretsSkipped };
}

/** Moves literal credentials out of a single request into environment secrets. */
export function moveRequestSecrets(request: HttpRequestTemplate): MovedRequestSecrets {
  const allocator = new SecretAllocator([]);
  const cleaned = moveRequestWithAllocator(request, allocator);
  return { request: cleaned, secrets: allocator.secrets };
}

/** Moves literal credentials out of an imported collection and replaces them with `{{name}}`. */
export function moveSecrets(
  collection: HttpCollection,
  options?: MoveSecretsOptions
): MovedCollectionSecrets {
  const secretVariableIds = options?.secretVariableIds;
  const reservedNames = collection.variables
    .filter(
      variable =>
        !isVariableMarkedSecret(variable, secretVariableIds) || !hasLiteralText(variable.value)
    )
    .map(variable => variable.name.trim())
    .filter(Boolean);
  const allocator = new SecretAllocator(reservedNames);

  const { variables, disabledSecretsSkipped } = moveVariableSecrets(
    collection.variables,
    secretVariableIds,
    allocator
  );
  const auth = moveAuthSecrets(collection.auth, allocator);
  const items: HttpItem[] = collection.items.map(item => {
    switch (item.kind) {
      case 'folder':
        return { ...item, auth: moveAuthSecrets(item.auth, allocator) };
      case 'request':
        return { ...item, request: moveRequestWithAllocator(item.request, allocator) };
      case 'unsupported':
        return item;
      default:
        return item satisfies never;
    }
  });

  return {
    collection: { ...collection, variables, auth, items },
    secrets: allocator.secrets,
    disabledSecretsSkipped
  };
}
