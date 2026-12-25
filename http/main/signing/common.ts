import { createPrivateKey, type KeyObject } from 'node:crypto';
import { isHeaderValue } from '@ext/http/shared/headers';
import { encodeUrlValue } from '@ext/http/shared/percentEncoding';

export interface SignedHeader {
  name: string;
  value: string;
}

export interface SigningFailure {
  ok: false;
  message: string;
}

export interface AuthChallenge {
  /** Lowercased authentication scheme (for example, `digest`, `basic`, `bearer`). */
  scheme: string;
  /** Present when the challenge uses RFC 9110 `token68` syntax instead of `auth-param`s. */
  token68?: string;
  /** Lowercased parameter names mapped to their decoded values. */
  params: ReadonlyMap<string, string>;
}

const HEADER_TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const ENCRYPTED_PEM_HEADER =
  /-----BEGIN ENCRYPTED PRIVATE KEY-----|Proc-Type:\s*4,\s*ENCRYPTED|DEK-Info:/i;
const PUBLIC_PEM_HEADER = /-----BEGIN (?:RSA |EC )?PUBLIC KEY-----/i;

/** RFC 3986 percent-encoding: unreserved characters stay literal, all other UTF-8 bytes become uppercase `%XX`. */
export const encodeRfc3986 = (text: string): string => encodeUrlValue(text);

export function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export const isValidHeaderName = (name: string): boolean => HEADER_TOKEN.test(name);

export const isValidHttpMethod = (method: string): boolean => HEADER_TOKEN.test(method);

/** Checks whether a string is safe to send inside an HTTP header value without line breaks or control characters. */
export const isSafeHeaderText = (value: string): boolean =>
  isHeaderValue(value) && !hasControlChars(value);

/** Lexicographic UTF-16 code-unit / ASCII code-point comparator for canonical parameter and header sorting. */
export const codePointCompare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Escapes backslashes and double quotes for an RFC 9110 `quoted-string`. */
export const escapeQuotedString = (value: string): string =>
  value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');

function hexNibble(code: number): number {
  if (code >= 0x30 && code <= 0x39) return code - 0x30;
  if (code >= 0x41 && code <= 0x46) return code - 0x41 + 10;
  if (code >= 0x61 && code <= 0x66) return code - 0x61 + 10;
  return -1;
}

/**
 * Decodes `%XX` UTF-8 sequences in a single linear pass, preserving malformed `%` literals without throwing.
 * When `plusAsSpace` is true, `+` is decoded as a space (`application/x-www-form-urlencoded`).
 */
export function decodePercentUtf8(text: string, plusAsSpace = false): string {
  const parts: string[] = [];
  const bytes: number[] = [];
  let runStart = 0;

  const flushBytes = (): void => {
    if (bytes.length === 0) return;
    parts.push(Buffer.from(bytes).toString('utf8'));
    bytes.length = 0;
  };

  for (let i = 0; i < text.length;) {
    const code = text.charCodeAt(i);
    if (code === 0x25 && i + 2 < text.length) {
      const hi = hexNibble(text.charCodeAt(i + 1));
      const lo = hexNibble(text.charCodeAt(i + 2));
      if (hi !== -1 && lo !== -1) {
        if (i > runStart) parts.push(text.slice(runStart, i));
        bytes.push((hi << 4) | lo);
        i += 3;
        runStart = i;
        continue;
      }
    }
    flushBytes();
    if (plusAsSpace && code === 0x2b) {
      if (i > runStart) parts.push(text.slice(runStart, i));
      parts.push(' ');
      i += 1;
      runStart = i;
      continue;
    }
    i += 1;
  }

  flushBytes();
  if (runStart < text.length) parts.push(text.slice(runStart));
  return parts.join('');
}

/** A field of one line drops the line breaks of a key pasted into it, and a key inside JSON has them as `\\n`. */
function withLineBreaks(pem: string): string {
  const text = pem.trim().replace(/(?:\\r)?\\n/g, '\n');
  const oneLine = /^(-----BEGIN [A-Z ]+-----)([A-Za-z0-9+/=\s]+)(-----END [A-Z ]+-----)$/.exec(
    text
  );
  if (!oneLine) return text;
  const [, begin, body, end] = oneLine;
  const lines = body.replace(/\s+/g, '').match(/.{1,64}/g) ?? [];
  return [begin, ...lines, end, ''].join('\n');
}

/** Parses an unencrypted PEM private key (PKCS#1, PKCS#8, or SEC1), refusing encrypted or invalid keys without echoing key text. */
export function parsePemPrivateKey(pem: string): { ok: true; key: KeyObject } | SigningFailure {
  if (pem.trim() === '') {
    return { ok: false, message: 'A PEM private key is required.' };
  }
  if (ENCRYPTED_PEM_HEADER.test(pem)) {
    return {
      ok: false,
      message: 'Encrypted PEM keys are not supported. Provide an unencrypted private key.'
    };
  }
  if (PUBLIC_PEM_HEADER.test(pem)) {
    return { ok: false, message: 'A private PEM key is required to sign, not a public key.' };
  }
  try {
    return { ok: true, key: createPrivateKey({ key: withLineBreaks(pem), format: 'pem' }) };
  } catch {
    return {
      ok: false,
      message: 'The PEM private key could not be read. Check that it is an unencrypted PEM key.'
    };
  }
}

const isOws = (code: number): boolean => code === 0x20 || code === 0x09;

function isTokenChar(code: number): boolean {
  if (code >= 0x30 && code <= 0x39) return true;
  if (code >= 0x41 && code <= 0x5a) return true;
  if (code >= 0x61 && code <= 0x7a) return true;
  switch (code) {
    case 0x21:
    case 0x23:
    case 0x24:
    case 0x25:
    case 0x26:
    case 0x27:
    case 0x2a:
    case 0x2b:
    case 0x2d:
    case 0x2e:
    case 0x5e:
    case 0x5f:
    case 0x60:
    case 0x7c:
    case 0x7e:
      return true;
    default:
      return false;
  }
}

function isToken68Char(code: number): boolean {
  if (code >= 0x30 && code <= 0x39) return true;
  if (code >= 0x41 && code <= 0x5a) return true;
  if (code >= 0x61 && code <= 0x7a) return true;
  return (
    code === 0x2d ||
    code === 0x2e ||
    code === 0x5f ||
    code === 0x7e ||
    code === 0x2b ||
    code === 0x2f
  );
}

function skipOws(input: string, pos: number): number {
  let i = pos;
  while (i < input.length && isOws(input.charCodeAt(i))) i += 1;
  return i;
}

function skipOwsAndCommas(input: string, pos: number): number {
  let i = pos;
  while (i < input.length) {
    const code = input.charCodeAt(i);
    if (!isOws(code) && code !== 0x2c) break;
    i += 1;
  }
  return i;
}

function readTokenEnd(input: string, start: number): number {
  let i = start;
  while (i < input.length && isTokenChar(input.charCodeAt(i))) i += 1;
  return i;
}

function readQuotedString(
  input: string,
  start: number
): { ok: true; value: string; next: number } | { ok: false; next: number } {
  const parts: string[] = [];
  let i = start + 1;
  let runStart = i;
  while (i < input.length) {
    const code = input.charCodeAt(i);
    if (code === 0x5c) {
      if (i + 1 >= input.length) return { ok: false, next: input.length };
      if (i > runStart) parts.push(input.slice(runStart, i));
      parts.push(input[i + 1]);
      i += 2;
      runStart = i;
      continue;
    }
    if (code === 0x22) {
      if (i > runStart) parts.push(input.slice(runStart, i));
      return { ok: true, value: parts.join(''), next: i + 1 };
    }
    i += 1;
  }
  return { ok: false, next: input.length };
}

function tryReadToken68(input: string, start: number): { value: string; next: number } | undefined {
  let i = start;
  while (i < input.length && isToken68Char(input.charCodeAt(i))) i += 1;
  if (i === start) return undefined;
  while (i < input.length && input.charCodeAt(i) === 0x3d) i += 1;
  const tokenEnd = i;
  const afterOws = skipOws(input, tokenEnd);
  if (afterOws === input.length || input.charCodeAt(afterOws) === 0x2c) {
    return { value: input.slice(start, tokenEnd), next: afterOws };
  }
  return undefined;
}

function readChallengeParams(
  input: string,
  start: number
): { params: Map<string, string>; next: number } {
  const params = new Map<string, string>();
  let pos = start;
  while (pos < input.length) {
    pos = skipOwsAndCommas(input, pos);
    if (pos >= input.length) break;
    const itemStart = pos;
    const nameEnd = readTokenEnd(input, pos);
    if (nameEnd === pos) break;
    const afterName = skipOws(input, nameEnd);
    if (afterName >= input.length || input.charCodeAt(afterName) !== 0x3d) {
      pos = itemStart;
      break;
    }
    const name = input.slice(pos, nameEnd).toLowerCase();
    const valStart = skipOws(input, afterName + 1);
    if (valStart >= input.length) {
      pos = valStart;
      break;
    }
    if (input.charCodeAt(valStart) === 0x22) {
      const quoted = readQuotedString(input, valStart);
      pos = quoted.next;
      if (!quoted.ok) break;
      if (!params.has(name)) params.set(name, quoted.value);
    } else {
      const valEnd = readTokenEnd(input, valStart);
      if (valEnd === valStart) {
        pos = valStart;
        break;
      }
      if (!params.has(name)) params.set(name, input.slice(valStart, valEnd));
      pos = valEnd;
    }
    pos = skipOws(input, pos);
    if (pos < input.length && input.charCodeAt(pos) === 0x2c) pos += 1;
    else if (pos < input.length) break;
  }
  return { params, next: pos };
}

/**
 * Parses one or more `WWW-Authenticate` header values into RFC 9110 challenges in O(n) time.
 * Handles multiple challenges per header, quoted strings with backslash escapes, commas inside quotes, and `token68`.
 */
export function parseAuthChallenges(values: readonly string[]): AuthChallenge[] {
  const challenges: AuthChallenge[] = [];
  for (const input of values) {
    let pos = 0;
    while (pos < input.length) {
      pos = skipOwsAndCommas(input, pos);
      if (pos >= input.length) break;
      const schemeEnd = readTokenEnd(input, pos);
      if (schemeEnd === pos) {
        pos = input.charCodeAt(pos) === 0x22 ? readQuotedString(input, pos).next : pos + 1;
        continue;
      }
      const scheme = input.slice(pos, schemeEnd).toLowerCase();
      pos = skipOws(input, schemeEnd);
      if (pos >= input.length || input.charCodeAt(pos) === 0x2c) {
        challenges.push({ scheme, params: new Map() });
        if (pos < input.length) pos += 1;
        continue;
      }
      const token68 = tryReadToken68(input, pos);
      if (token68 !== undefined) {
        challenges.push({ scheme, token68: token68.value, params: new Map() });
        pos = token68.next;
        if (pos < input.length && input.charCodeAt(pos) === 0x2c) pos += 1;
        continue;
      }
      const { params, next } = readChallengeParams(input, pos);
      challenges.push({ scheme, params });
      pos = next;
    }
  }
  return challenges;
}
