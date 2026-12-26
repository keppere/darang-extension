import type { HttpField } from './collection.types';
import {
  base64Marked,
  joinMarked,
  maskMarked,
  plainText,
  SECRET_MASK,
  secretNamesIn,
  type MarkedText
} from './markedText';
import {
  fillText,
  hasLiteralText,
  parseTemplate,
  type FillProblem,
  type Filled,
  type VariableScope
} from './variables';

export interface OutgoingHeader {
  name: string;
  value: MarkedText;
  /** Its value is a credential, whatever the name says. */
  isCredential?: boolean;
}

const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
/** Tab, and what fits in one byte. Not CR, LF or NUL, which would end the header or the request. */
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]*$/;

/** What a header's name and a protocol are made of. */
export const isToken = (text: string): boolean => TOKEN.test(text);

export const isHeaderValue = (text: string): boolean => HEADER_VALUE.test(text);

/** Headers whose value is a credential, whether or not it came from a secret. */
const CREDENTIAL_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'api-key',
  'apikey',
  'x-auth-token',
  'x-access-token',
  'x-amz-security-token',
  'x-csrf-token',
  'x-xsrf-token',
  'x-goog-api-key',
  'x-functions-key',
  'ocp-apim-subscription-key',
  'private-token'
]);

/**
 * Headers the engine sets from the URL, the body and the environment. Set by a request, they could reach another site
 * behind the same address (`Host`), hide a second request in the first, or speak for the proxy.
 */
const ENGINE_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'upgrade',
  'te',
  'trailer',
  'expect',
  'proxy-authorization',
  'proxy-connection'
]);

/** `X-Acme-Token` and its like, of APIs that name the header after themselves. */
const CREDENTIAL_SUFFIX = /[-_](?:token|secret|password|api-?key)$/;

/**
 * `Bearer ` and its like, in front of a credential. A short word without digits, but for the schemes that have some: anything else could be
 * a key.
 */
const ANY_SCHEME = /^\s*(?:[A-Za-z][A-Za-z-]{0,19}|AWS4-HMAC-SHA256|SCRAM-SHA-(?:1|256))\s+/i;
/** Where another word than these could be the credential itself. */
const KNOWN_SCHEME = /^\s*(?:basic|bearer|digest|token|apikey)\s+/i;

const SCHEME_OF_REFERENCE = new RegExp(`${KNOWN_SCHEME.source}(?=\\{\\{)`, 'i');

/** `{{token}}` of `Bearer {{token}}`: a scheme before a variable is no credential. */
export const withoutScheme = (text: string): string => text.replace(SCHEME_OF_REFERENCE, '');

const hasScheme = (name: string): boolean => /^(?:proxy-)?authorization$/i.test(name.trim());

/** Where the credential begins in a value that holds one: behind its scheme, which is none. */
export function credentialStart({ name, value }: Pick<HttpField, 'name' | 'value'>): number {
  return (hasScheme(name) ? ANY_SCHEME : KNOWN_SCHEME).exec(value)?.[0].length ?? 0;
}

/** A part of a text. */
export interface Stretch {
  start: number;
  end: number;
}

/** The value of the cookie that a place in a `Cookie` header is in. All of what has no `=`. */
export function cookieValueAt(value: string, cursor: number): Stretch {
  const start = value.slice(0, cursor).lastIndexOf(';') + 1;
  const next = value.indexOf(';', start);
  const end = next === -1 ? value.length : next;
  const pair = value.slice(start, end);
  const equals = pair.indexOf('=');
  const before = equals === -1 ? pair.length - pair.trimStart().length : equals + 1;
  return { start: start + before, end };
}

/** What a variable replaces in a header that has parts of its own. */
export const cookieIn = (
  { name, value }: Pick<HttpField, 'name' | 'value'>,
  cursor: number
): Stretch | undefined =>
  name.trim().toLowerCase() === 'cookie' ? cookieValueAt(value, cursor) : undefined;

export function isCredentialHeader(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return CREDENTIAL_HEADERS.has(lower) || CREDENTIAL_SUFFIX.test(lower);
}

export const isCredential = ({ name, isCredential }: OutgoingHeader): boolean =>
  isCredential === true || isCredentialHeader(name);

/** Fills in the enabled headers. Rows with neither a name nor a value are skipped. */
export function fillHeaders(
  headers: readonly HttpField[],
  scope: VariableScope
): Filled<OutgoingHeader[]> {
  const problems: FillProblem[] = [];
  const outgoing: OutgoingHeader[] = [];
  for (const header of headers) {
    if (header.enabled === false || (header.name.trim() === '' && header.value === '')) continue;
    const filled = fillHeader(header, scope);
    if (filled.ok) outgoing.push(filled.value);
    else problems.push(...filled.problems.map(problem => ({ ...problem, fieldId: header.id })));
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, value: outgoing };
}

/** Fills in one header, also one built by a sign-in method. */
export function fillHeader(
  header: Pick<HttpField, 'name' | 'value'>,
  scope: VariableScope
): Filled<OutgoingHeader> {
  const name = fillText(header.name.trim(), scope);
  const value = fillText(header.value, scope);
  if (!name.ok || !value.ok) {
    return {
      ok: false,
      problems: [...(name.ok ? [] : name.problems), ...(value.ok ? [] : value.problems)]
    };
  }
  // Names are shown, logged and kept in history as they are.
  const secrets = secretNamesIn(name.value);
  if (secrets.length > 0) {
    return { ok: false, problems: [{ kind: 'secret-in-name', names: secrets }] };
  }
  return checkHeader({ name: name.value.text, value: value.value });
}

/** Refuses a header that would break the request or belongs to the engine. */
export function checkHeader(header: OutgoingHeader): Filled<OutgoingHeader> {
  const problems: FillProblem[] = [];
  if (!TOKEN.test(header.name)) problems.push({ kind: 'invalid-header-name' });
  else if (ENGINE_HEADERS.has(header.name.toLowerCase())) {
    problems.push({ kind: 'reserved-header', name: header.name });
  }
  if (!isHeaderValue(header.value.text)) problems.push({ kind: 'invalid-header-value' });
  return problems.length > 0 ? { ok: false, problems } : { ok: true, value: header };
}

/** For a preview or history: a credential header hides its whole value, also when the user typed it in. */
export function maskHeader(header: OutgoingHeader): { name: string; value: string } {
  return {
    name: header.name,
    value: isCredential(header) && header.value.text !== '' ? SECRET_MASK : maskMarked(header.value)
  };
}

/** Whether a header template holds a credential itself, which would be saved and synced as plain text. */
export function holdsLiteralCredential(header: Pick<HttpField, 'name' | 'value'>): boolean {
  if (!isCredentialHeader(header.name)) return false;
  const headerName = header.name.trim().toLowerCase();
  if (headerName === 'cookie') {
    return header.value.split(';').some(pair => {
      const equals = pair.indexOf('=');
      return hasLiteralText(equals === -1 ? pair : pair.slice(equals + 1));
    });
  }
  // Only these have schemes that are not known. In another header the word could be the credential.
  if (!hasScheme(headerName)) return hasLiteralText(withoutScheme(header.value));
  const [first, ...rest] = parseTemplate(header.value.trim());
  if (first?.kind !== 'text') return hasLiteralText(header.value);
  if (rest.length === 0) return true;
  // `Bearer {{token}}`: the scheme is not the credential.
  const isScheme = ANY_SCHEME.exec(first.text)?.[0] === first.text;
  return !isScheme || rest.some(part => part.kind === 'text' && part.text.trim() !== '');
}

/** `Bearer <token>`. */
export function bearerCredentials(token: MarkedText): MarkedText {
  return joinMarked([plainText('Bearer '), token]);
}

/** `Basic <user:password>`, with the part of the Base64 that holds a secret marked. */
export function basicCredentials(username: MarkedText, password: MarkedText): MarkedText {
  const pair = joinMarked([username, plainText(':'), password]);
  return joinMarked([plainText('Basic '), base64Marked(pair)]);
}
