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
import { holdsLiteralCredential, isCredentialHeader } from '@ext/http/shared/headers';
import { hasLiteralText, parseTemplate } from '@ext/http/shared/variables';
import { isCredentialName, looksLikeToken } from './credentialNames';
import { moveBodySecrets } from './moveBodySecrets';
import { moveUnsupportedAuthSecrets } from './moveUnsupportedAuth';
import {
  replaceLiteralStretches,
  SecretAllocator,
  secretRef,
  toVariableName
} from './secretAllocator';
import { collectionReferences, requestReferences } from './templates';
import { safeDecodePercent, splitUrlQueryAndFragment } from './textHelpers';

export { isCredentialName as isCredentialQueryParam, toVariableName };

export interface MovedCollectionSecrets {
  collection: HttpCollection;
  secrets: SecretValue[];
  disabledSecretsSkipped: number;
  credentialsInBody: number;
}

export interface MovedRequestSecrets {
  request: HttpRequestTemplate;
  secrets: SecretValue[];
  credentialsInBody: number;
}

export interface MoveSecretsOptions {
  secretVariableIds?: ReadonlySet<string>;
}

/** Matches `scheme://userinfo@rest` linearly, where userinfo ends at the last `@` in authority. */
const URL_USERINFO = /^([^/?#\\]*:\/\/)([^/?#\\]+)@([\s\S]*)$/;
const AUTH_SCHEME = /^([A-Za-z][\w-]*)(\s+)([\s\S]+)$/;

const moved = (template: string, name: string, allocator: SecretAllocator): string =>
  hasLiteralText(template) ? replaceLiteralStretches(template, name, allocator) : template;

export function moveAuthSecrets(
  auth: HttpAuth | undefined,
  allocator: SecretAllocator
): HttpAuth | undefined {
  if (!auth) return undefined;
  switch (auth.kind) {
    case 'basic':
      // Some APIs take the key as the user name, with no password.
      if (auth.password === '' && looksLikeToken(auth.username)) {
        return {
          ...auth,
          username: replaceLiteralStretches(auth.username, 'basicUsername', allocator)
        };
      }
      if (!hasLiteralText(auth.password)) return auth;
      return {
        ...auth,
        password: replaceLiteralStretches(auth.password, 'basicPassword', allocator)
      };
    case 'bearer':
      if (!hasLiteralText(auth.token)) return auth;
      return { ...auth, token: replaceLiteralStretches(auth.token, 'bearerToken', allocator) };
    case 'api-key':
      if (!hasLiteralText(auth.value)) return auth;
      return {
        ...auth,
        value: replaceLiteralStretches(auth.value, auth.name || 'apiKey', allocator)
      };
    case 'oauth2':
      if (!hasLiteralText(auth.clientSecret)) return auth;
      return {
        ...auth,
        clientSecret: replaceLiteralStretches(auth.clientSecret, 'oauthClientSecret', allocator)
      };
    case 'digest':
      return { ...auth, password: moved(auth.password, 'digestPassword', allocator) };
    case 'ntlm':
      return { ...auth, password: moved(auth.password, 'ntlmPassword', allocator) };
    case 'jwt':
      return { ...auth, key: moved(auth.key, 'jwtKey', allocator) };
    case 'aws':
      return {
        ...auth,
        secretAccessKey: moved(auth.secretAccessKey, 'awsSecretAccessKey', allocator),
        sessionToken: moved(auth.sessionToken, 'awsSessionToken', allocator)
      };
    case 'oauth1':
      return {
        ...auth,
        consumerSecret: moved(auth.consumerSecret, 'oauthConsumerSecret', allocator),
        tokenSecret: moved(auth.tokenSecret, 'oauthTokenSecret', allocator)
      };
    case 'unsupported':
      return { ...auth, original: moveUnsupportedAuthSecrets(auth.original, allocator) };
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
        return `${lead}${replaceLiteralStretches(part.trim(), 'cookie', allocator)}`;
      }
      const keyPart = part.slice(0, equals);
      const valPart = part.slice(equals + 1);
      if (!hasLiteralText(valPart)) return part;
      const name = toVariableName(`cookie_${keyPart.trim()}`, 'cookie');
      return `${keyPart}=${replaceLiteralStretches(valPart.trim(), name, allocator)}`;
    })
    .join(';');
}

export function moveHeaderSecret(header: HttpField, allocator: SecretAllocator): HttpField {
  if (!holdsLiteralCredential(header)) {
    // `X-CSRF-Token-Value` and its like: no header Darang knows, and still a credential by its name.
    return !isCredentialHeader(header.name) &&
      isCredentialName(header.name, header.value) &&
      hasLiteralText(header.value)
      ? { ...header, value: replaceLiteralStretches(header.value.trim(), header.name, allocator) }
      : header;
  }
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
        value: `${scheme}${space}${replaceLiteralStretches(credential, baseName, allocator)}`
      };
    }
  }
  return {
    ...header,
    value: replaceLiteralStretches(header.value.trim(), header.name, allocator)
  };
}

function moveUrlUserinfo(url: string, allocator: SecretAllocator): string {
  const match = URL_USERINFO.exec(url.trim());
  if (!match) return url;
  const [, prefix, userinfo, rest] = match;
  const colon = userinfo.indexOf(':');
  if (colon !== -1) {
    const user = userinfo.slice(0, colon);
    const password = userinfo.slice(colon + 1);
    if (password === '' && looksLikeToken(safeDecodePercent(user))) {
      const token = replaceLiteralStretches(user, 'urlToken', allocator, safeDecodePercent);
      return `${prefix}${token}:@${rest}`;
    }
    if (!hasLiteralText(password)) return url;
    const replaced = replaceLiteralStretches(password, 'urlPassword', allocator, safeDecodePercent);
    return `${prefix}${user}:${replaced}@${rest}`;
  }
  if (!hasLiteralText(userinfo)) return url;
  const replaced = replaceLiteralStretches(userinfo, 'urlToken', allocator, safeDecodePercent);
  return `${prefix}${replaced}@${rest}`;
}

function moveKvPairs(pairsText: string, allocator: SecretAllocator): string {
  return pairsText
    .split('&')
    .map(pair => {
      const eq = pair.indexOf('=');
      if (eq === -1) return pair;
      const key = pair.slice(0, eq);
      const val = pair.slice(eq + 1);
      const decodedKey = safeDecodePercent(key);
      const decodedVal = safeDecodePercent(val);
      if (!isCredentialName(decodedKey, decodedVal) || !hasLiteralText(val)) return pair;
      const replaced = replaceLiteralStretches(val, decodedKey, allocator, safeDecodePercent);
      return `${key}=${replaced}`;
    })
    .join('&');
}

function moveFragmentSecrets(fragment: string, allocator: SecretAllocator): string {
  if (fragment.length <= 1 || !fragment.includes('=')) return fragment;
  const body = fragment.slice(1);
  const qIdx = body.indexOf('?');
  const eqIdx = body.indexOf('=');
  if (qIdx !== -1 && (eqIdx === -1 || qIdx < eqIdx)) {
    return `#${body.slice(0, qIdx + 1)}${moveKvPairs(body.slice(qIdx + 1), allocator)}`;
  }
  return `#${moveKvPairs(body, allocator)}`;
}

function moveUrlSecrets(url: string, allocator: SecretAllocator): string {
  const withUserinfo = moveUrlUserinfo(url, allocator);
  const { beforeQuery, query, fragment } = splitUrlQueryAndFragment(withUserinfo);
  const nextQuery = query !== undefined ? `?${moveKvPairs(query, allocator)}` : '';
  const nextFragment = moveFragmentSecrets(fragment, allocator);
  return `${beforeQuery}${nextQuery}${nextFragment}`;
}

function moveParamSecret(param: HttpField, allocator: SecretAllocator): HttpField {
  if (!isCredentialName(param.name, param.value) || !hasLiteralText(param.value)) return param;
  return { ...param, value: replaceLiteralStretches(param.value, param.name, allocator) };
}

function moveRequestWithAllocator(
  request: HttpRequestTemplate,
  allocator: SecretAllocator
): { request: HttpRequestTemplate; credentialsInBody: number } {
  const movedBody = moveBodySecrets(request.body, allocator);
  return {
    request: {
      ...request,
      url: moveUrlSecrets(request.url, allocator),
      params: request.params.map(param => moveParamSecret(param, allocator)),
      headers: request.headers.map(header => moveHeaderSecret(header, allocator)),
      ...(movedBody.body !== undefined ? { body: movedBody.body } : {}),
      auth: moveAuthSecrets(request.auth, allocator)
    },
    credentialsInBody: movedBody.credentialsInBody
  };
}

function isVariableSecret(
  variable: HttpVariable,
  secretVariableIds?: ReadonlySet<string>
): boolean {
  if (secretVariableIds?.has(variable.id)) return true;
  if (isRecord(variable) && variable.type === 'secret') return true;
  return isCredentialName(variable.name, variable.value);
}

function hasTemplateVariable(value: string): boolean {
  return parseTemplate(value).some(part => part.kind === 'variable');
}

function stripSecretType(variable: HttpVariable, value: string): HttpVariable {
  return {
    id: variable.id,
    name: variable.name,
    value,
    ...(variable.enabled === false ? { enabled: false } : {}),
    ...(variable.description !== undefined ? { description: variable.description } : {})
  };
}

function moveVariableSecrets(
  variables: readonly HttpVariable[],
  secretVariableIds: ReadonlySet<string> | undefined,
  allocator: SecretAllocator
): { variables: HttpVariable[]; disabledSecretsSkipped: number } {
  const kept: HttpVariable[] = [];
  let disabledSecretsSkipped = 0;
  for (const variable of variables) {
    if (!isVariableSecret(variable, secretVariableIds)) {
      kept.push(variable);
      continue;
    }
    if (!hasLiteralText(variable.value)) {
      kept.push(stripSecretType(variable, variable.value));
      continue;
    }
    // Disabled secret variables are dropped so their literal values are never stored in plain text.
    if (variable.enabled === false) {
      disabledSecretsSkipped++;
      continue;
    }
    if (hasTemplateVariable(variable.value)) {
      const replaced = replaceLiteralStretches(
        variable.value,
        variable.name,
        allocator,
        undefined,
        true
      );
      kept.push(stripSecretType(variable, replaced));
      continue;
    }
    const allocated = allocator.allocate(variable.name, variable.value, true);
    if (allocated !== variable.name.trim()) {
      kept.push(stripSecretType(variable, secretRef(allocated)));
    }
  }
  return { variables: kept, disabledSecretsSkipped };
}

/** Moves literal credentials out of a single request into environment secrets. */
export function moveRequestSecrets(request: HttpRequestTemplate): MovedRequestSecrets {
  // A name the request already uses means a variable of the reader's, not the credential moved out here.
  const allocator = new SecretAllocator(requestReferences(request));
  const moved = moveRequestWithAllocator(request, allocator);
  return {
    request: moved.request,
    secrets: allocator.secrets,
    credentialsInBody: moved.credentialsInBody
  };
}

/** Moves literal credentials out of an imported collection and replaces them with `{{name}}`. */
export function moveSecrets(
  collection: HttpCollection,
  options?: MoveSecretsOptions
): MovedCollectionSecrets {
  const secretVariableIds = options?.secretVariableIds;
  // Reserve plain variable names and mixed-value secret variable names so new secrets never shadow them.
  const reservedNames = collection.variables
    .filter(
      variable =>
        !isVariableSecret(variable, secretVariableIds) ||
        !hasLiteralText(variable.value) ||
        (variable.enabled !== false && hasTemplateVariable(variable.value))
    )
    .map(variable => variable.name.trim())
    .filter(Boolean);
  // A reference to a name the collection does not define means a variable of the reader's.
  const movedNames = new Set(
    collection.variables
      .filter(
        variable =>
          variable.enabled !== false &&
          isVariableSecret(variable, secretVariableIds) &&
          hasLiteralText(variable.value) &&
          !hasTemplateVariable(variable.value)
      )
      .map(variable => variable.name.trim())
  );
  for (const name of collectionReferences(collection)) {
    if (!movedNames.has(name)) reservedNames.push(name);
  }
  const allocator = new SecretAllocator(reservedNames);

  const { variables, disabledSecretsSkipped } = moveVariableSecrets(
    collection.variables,
    secretVariableIds,
    allocator
  );
  const auth = moveAuthSecrets(collection.auth, allocator);
  let credentialsInBody = 0;
  const items: HttpItem[] = collection.items.map(item => {
    switch (item.kind) {
      case 'folder':
        return { ...item, auth: moveAuthSecrets(item.auth, allocator) };
      case 'request': {
        const moved = moveRequestWithAllocator(item.request, allocator);
        credentialsInBody += moved.credentialsInBody;
        return { ...item, request: moved.request };
      }
      case 'unsupported':
        return item;
      default:
        return item satisfies never;
    }
  });

  return {
    collection: { ...collection, variables, auth, items },
    secrets: allocator.secrets,
    disabledSecretsSkipped,
    credentialsInBody
  };
}
