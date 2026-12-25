import { SECRET_MASK } from '@ext/http/shared/markedText';
import { parseTemplate } from '@ext/http/shared/variables';

/** Shared normalized credential names used across query params, fragments, bodies, variables and auth. */
const CREDENTIAL_NAMES = new Set([
  'accesskey',
  'accesstoken',
  'apikey',
  'apisecret',
  'apitoken',
  'appsecret',
  'auth',
  'authorization',
  'authtoken',
  'bearer',
  'bearertoken',
  'clientsecret',
  'credential',
  'credentials',
  'csrftoken',
  'idtoken',
  'jsessionid',
  'jwt',
  'oauthtoken',
  'ocpapimsubscriptionkey',
  'pass',
  'passphrase',
  'passwd',
  'password',
  'phpsessid',
  'privatekey',
  'privatetoken',
  'pwd',
  'refreshtoken',
  'sastoken',
  'secret',
  'secretaccesskey',
  'secretkey',
  'session',
  'sessionid',
  'sessiontoken',
  'sharedsecret',
  'sid',
  'sig',
  'signature',
  'subscriptionkey',
  'token',
  'webhooksecret',
  'xaccesstoken',
  'xamzcredential',
  'xamzsecuritytoken',
  'xamzsignature',
  'xapikey',
  'xauthtoken',
  'xfunctionskey',
  'xgoogapikey',
  'xgoogcredential',
  'xgoogsignature',
  'xsrftoken'
]);

/** Extra field names treated as credentials only inside unsupported auth objects. */
const UNSUPPORTED_AUTH_EXTRA = new Set([
  'authorization',
  'cookie',
  'signature',
  'nonce',
  'opaque',
  'pwd'
]);

const CREDENTIAL_SUFFIX =
  /(?:password|passphrase|secret|token|credential|credentials|apikey|accesskey|privatekey|secretkey)$/i;

const UNSUPPORTED_AUTH_SUFFIX = /(?:password|passphrase|secret|token|key|credential|credentials)$/i;

const TOKEN_SHAPE = /^[A-Za-z0-9_.-]{20,}$/;

/** Tokens that say what they are by how they begin, whatever the name of their field: code hosts, clouds, payments, chats, JWTs. */
const KNOWN_TOKEN =
  /(?<![A-Za-z0-9])(?:(?:gh[opsur]_|github_pat_|glpat-|rk_live_|xox[abeoprs]-|AKIA|ASIA|AIza)[\w-]{10}|sk[-_][\w-]{20})|(?<![\w-])eyJ[\w-]{5,}\.eyJ[\w-]{10}/;
/** To their end, with the signature a JWT has. */
const KNOWN_TOKENS = new RegExp(`(?:${KNOWN_TOKEN.source})[\\w-]*(?:\\.[\\w-]+)*`, 'g');

export const holdsKnownToken = (text: string): boolean => KNOWN_TOKEN.test(text);
export const maskKnownTokens = (text: string): string => text.replace(KNOWN_TOKENS, SECRET_MASK);

const normalizeName = (name: string): string => name.trim().toLowerCase().replace(/[-_]/g, '');

function isTokenRun(text: string): boolean {
  const trimmed = text.trim();
  return TOKEN_SHAPE.test(trimmed) && /\d/.test(trimmed);
}

/** True when a value looks like an opaque API key or token (20+ `[A-Za-z0-9_.-]` chars with a digit). */
export function looksLikeToken(value: string): boolean {
  return parseTemplate(value).some(part => part.kind === 'text' && isTokenRun(part.text));
}

/**
 * True when a query param, fragment key, body field or variable name holds a credential.
 * Plain `key` is excluded unless its value looks like a token.
 */
export function isCredentialName(name: string, value?: string): boolean {
  const normalized = normalizeName(name);
  if (normalized === '') return false;
  if (CREDENTIAL_NAMES.has(normalized) || CREDENTIAL_SUFFIX.test(normalized)) return true;
  if (normalized === 'key' && value !== undefined && looksLikeToken(value)) return true;
  return false;
}

/** True when a property or `{ key, value }` entry inside an unsupported auth block holds a credential. */
export function isUnsupportedAuthSecretName(name: string): boolean {
  const normalized = normalizeName(name);
  if (normalized === '') return false;
  return (
    CREDENTIAL_NAMES.has(normalized) ||
    UNSUPPORTED_AUTH_EXTRA.has(normalized) ||
    UNSUPPORTED_AUTH_SUFFIX.test(normalized)
  );
}
