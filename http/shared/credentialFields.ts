import type { HttpAuth, HttpCollection, HttpField, HttpItem } from './collection.types';
import type { SecretValue } from './environment';
import { holdsLiteralCredential } from './headers';
import { moveAuthSecrets, moveHeaderSecret } from './transfer/moveSecrets';
import { replaceLiteralStretches, SecretAllocator, secretRef } from './transfer/secretAllocator';
import { holdsLiteralValue } from './valueRules';
import { hasLiteralText, parseTemplate, VARIABLE_REFERENCE } from './variables';

/**
 * A collection is synced and exported as plain text, so a credential typed into one of its fields is held back from it
 * until it is a secret of an environment. These are the fields that have one: that of a sign-in, headers and a request's
 * own values by id.
 */
export type CredentialField = SignInCredential | `header:${string}` | `value:${string}`;

/** Most sign-ins have one. That of AWS has a session token too, and that of OAuth 1.0 the secret of its token. */
export const SIGN_IN_CREDENTIALS = ['sign-in', 'sign-in-token'] as const;
export type SignInCredential = (typeof SIGN_IN_CREDENTIALS)[number];

export const headerField = (id: string): CredentialField => `header:${id}`;
/** A value that a request has of its own for a variable. */
export const valueField = (id: string): CredentialField => `value:${id}`;

/** The template in a field of a sign-in that takes a credential; `undefined` when it has no such field. */
export function credentialOf(
  auth: HttpAuth | undefined,
  field: SignInCredential = 'sign-in'
): string | undefined {
  if (field === 'sign-in-token') {
    if (auth?.kind === 'aws') return auth.sessionToken;
    return auth?.kind === 'oauth1' ? auth.tokenSecret : undefined;
  }
  switch (auth?.kind) {
    case 'basic':
    case 'digest':
    case 'ntlm':
      return auth.password;
    case 'bearer':
      return auth.token;
    case 'api-key':
      return auth.value;
    case 'oauth2':
      return auth.clientSecret;
    case 'jwt':
      return auth.key;
    case 'aws':
      return auth.secretAccessKey;
    case 'oauth1':
      return auth.consumerSecret;
    case undefined:
    case 'none':
    case 'inherit':
    case 'unsupported':
      return undefined;
    default:
      return auth satisfies never;
  }
}

export function withCredential(
  auth: HttpAuth,
  credential: string,
  field: SignInCredential = 'sign-in'
): HttpAuth {
  if (field === 'sign-in-token') {
    if (auth.kind === 'aws') return { ...auth, sessionToken: credential };
    return auth.kind === 'oauth1' ? { ...auth, tokenSecret: credential } : auth;
  }
  switch (auth.kind) {
    case 'basic':
    case 'digest':
    case 'ntlm':
      return { ...auth, password: credential };
    case 'bearer':
      return { ...auth, token: credential };
    case 'api-key':
      return { ...auth, value: credential };
    case 'oauth2':
      return { ...auth, clientSecret: credential };
    case 'jwt':
      return { ...auth, key: credential };
    case 'aws':
      return { ...auth, secretAccessKey: credential };
    case 'oauth1':
      return { ...auth, consumerSecret: credential };
    case 'none':
    case 'inherit':
    case 'unsupported':
      return auth;
    default:
      return auth satisfies never;
  }
}

/** What of a field may be saved, and what is held back. */
export interface Gated<T> {
  saved: T;
  held?: string;
}

/** The credential itself, not a word more: a sign-in's other fields are saved as they are typed. */
export const gateCredential = (template: string): Gated<string> =>
  hasLiteralText(template) ? { saved: '', held: template } : { saved: template };

/** By its name as well as its value: `Authorization` typed over another name makes a credential of what is there. */
export const gateHeader = (header: HttpField): Gated<HttpField> =>
  holdsLiteralCredential(header)
    ? { saved: { ...header, value: '' }, held: header.value }
    : { saved: header };

export const gateValue = (value: HttpField, secretNames: ReadonlySet<string>): Gated<HttpField> =>
  holdsLiteralValue(value, secretNames)
    ? { saved: { ...value, value: '' }, held: value.value }
    : { saved: value };

/** What names a template mentions. */
const namesIn = (template: string): string[] =>
  parseTemplate(template).flatMap(part => (part.kind === 'variable' ? [part.name] : []));

const renamed = (template: string, names: ReadonlyMap<string, string>): string =>
  parseTemplate(template)
    .map(part => (part.kind === 'text' ? part.text : secretRef(names.get(part.name) ?? part.name)))
    .join('');

/** A template whose credential becomes secrets, once these have names. */
export interface SecretsToSave {
  secrets: SecretValue[];
  /** The template with the names the secrets were given, in the order of `secrets`. */
  template(names: readonly string[]): string;
}

function toSave(template: string, move: (allocator: SecretAllocator) => string): SecretsToSave {
  // Not the names it mentions already, or these could not be told apart from the new ones.
  const allocator = new SecretAllocator(namesIn(template));
  const moved = move(allocator);
  const { secrets } = allocator;
  return {
    secrets,
    template: names => renamed(moved, new Map(secrets.map(({ name }, i) => [name, names[i]])))
  };
}

export const signInToSave = (
  auth: HttpAuth,
  credential: string,
  field: SignInCredential = 'sign-in'
): SecretsToSave =>
  toSave(credential, allocator => {
    // The other fields are saved already, so only this credential is looked at.
    let alone: HttpAuth = 'username' in auth ? { ...auth, username: '' } : auth;
    for (const each of SIGN_IN_CREDENTIALS) {
      alone = withCredential(alone, each === field ? credential : '', each);
    }
    return credentialOf(moveAuthSecrets(alone, allocator), field) ?? '';
  });

/** Keeps `Bearer`, and the names of cookies. A header that was renamed after its credential was typed is all secret. */
export const headerToSave = (header: HttpField): SecretsToSave =>
  toSave(header.value, allocator =>
    holdsLiteralCredential(header)
      ? moveHeaderSecret(header, allocator).value
      : replaceLiteralStretches(header.value.trim(), header.name, allocator)
  );

export const valueToSave = ({ name, value }: HttpField): SecretsToSave =>
  toSave(value, allocator => replaceLiteralStretches(value.trim(), name, allocator));

/** The sign-in an item says itself, or that of the collection without an item. */
export function ownSignIn(collection: HttpCollection, itemId?: string): HttpAuth | undefined {
  if (itemId === undefined) return collection.auth;
  const item = collection.items.find(({ id }) => id === itemId);
  if (item?.kind === 'request') return item.request.auth;
  return item?.kind === 'folder' ? item.auth : undefined;
}

/** Where a sign-in is said: the collection's own when `itemId` is left out. */
export function setSignIn(
  collection: HttpCollection,
  itemId: string | undefined,
  auth: HttpAuth
): HttpCollection {
  if (itemId === undefined) return { ...collection, auth };
  const items = collection.items.map((item): HttpItem => {
    if (item.id !== itemId) return item;
    if (item.kind === 'request') return { ...item, request: { ...item.request, auth } };
    return item.kind === 'folder' ? { ...item, auth } : item;
  });
  return { ...collection, items };
}

/** A login in the URL cannot be sent, and would be saved with it. */
const URL_LOGIN = /^\s*([^/?#\\]*:\/\/)([^/?#\\]+)@([\s\S]*)$/;

/** The login of `https://user:password@host`, and the URL without it. An API key often stands there as the user name. */
export function takeUrlLogin(
  url: string
): { url: string; username: string; password: string } | undefined {
  const match = URL_LOGIN.exec(url);
  if (!match || !hasLiteralText(match[2])) return undefined;
  const [, scheme, login, rest] = match;
  const colon = login.indexOf(':');
  return {
    url: scheme + rest,
    username: decoded(colon === -1 ? login : login.slice(0, colon)),
    password: colon === -1 ? '' : decoded(login.slice(colon + 1))
  };
}

const URL_AUTHORITY = /^\s*[^/?#\\]*:\/\/(?:\[[^\]]*\])?([^/?#\\]*)/;

/** `https://user:pass`, before the `@` is typed: a password so far, as no port has letters. */
export function isLoginBeingTyped(url: string): boolean {
  const authority = URL_AUTHORITY.exec(url.replace(VARIABLE_REFERENCE, ''))?.[1] ?? '';
  const colon = authority.indexOf(':');
  return !authority.includes('@') && colon !== -1 && !/^\d*$/.test(authority.slice(colon + 1));
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    // A stray `%` is itself.
    return text;
  }
}
