import { createHmac, sign } from 'node:crypto';
import {
  codePointCompare,
  decodePercentUtf8,
  encodeRfc3986,
  escapeQuotedString,
  hasControlChars,
  isSafeHeaderText,
  isValidHttpMethod,
  parsePemPrivateKey,
  type SignedHeader,
  type SigningFailure
} from './common';

export type OAuth1SignatureMethod = 'HMAC-SHA1' | 'HMAC-SHA256' | 'RSA-SHA1' | 'PLAINTEXT';

export type OAuth1Placement = 'header' | 'query' | 'form';

export interface OAuth1Field {
  name: string;
  value: string;
}

export interface SignOAuth1Input {
  method: string;
  url: string;
  /** Decoded name/value pairs from an `application/x-www-form-urlencoded` body, when present. */
  formFields?: readonly OAuth1Field[];
  consumerKey: string;
  /** Shared consumer secret (HMAC-* / PLAINTEXT) or unencrypted RSA PEM private key (RSA-SHA1). */
  consumerSecret: string;
  token?: string;
  tokenSecret?: string;
  signatureMethod: OAuth1SignatureMethod;
  /** Sent only in the `Authorization` header (not signed, omitted for query/form placement). */
  realm?: string;
  /** Unix timestamp in seconds. */
  timestamp: string | number;
  nonce: string;
  /** Value for `oauth_body_hash` when signing a non-form entity body. */
  bodyHash?: string;
  placement: OAuth1Placement;
  /** Whether to include `oauth_version="1.0"`. Defaults to `true` (RFC 5849 marks it optional). */
  includeVersion?: boolean;
}

export type OAuth1SignedOutput =
  | {
      placement: 'header';
      /** For PLAINTEXT, this header contains the raw consumer and token secrets and is as secret as its key. */
      header: SignedHeader;
    }
  | {
      placement: 'query';
      /** Unencoded query parameters to append. For PLAINTEXT, `oauth_signature` is as secret as its key. */
      params: readonly OAuth1Field[];
    }
  | {
      placement: 'form';
      /** Unencoded form fields to append. For PLAINTEXT, `oauth_signature` is as secret as its key. */
      fields: readonly OAuth1Field[];
    };

export type OAuth1SignResult = ({ ok: true } & OAuth1SignedOutput) | SigningFailure;

const DIGITS_ONLY = /^\d+$/;

function normalizeTimestamp(
  timestamp: string | number
): { ok: true; value: string } | SigningFailure {
  if (typeof timestamp === 'number') {
    if (!Number.isInteger(timestamp) || timestamp < 0) {
      return { ok: false, message: 'The OAuth 1.0 timestamp must be a non-negative integer.' };
    }
    return { ok: true, value: String(timestamp) };
  }
  if (!DIGITS_ONLY.test(timestamp)) {
    return { ok: false, message: 'The OAuth 1.0 timestamp must contain only digits.' };
  }
  return { ok: true, value: timestamp };
}

function parseQueryFields(rawSearch: string): OAuth1Field[] {
  const query = rawSearch.startsWith('?') ? rawSearch.slice(1) : rawSearch;
  if (query === '') return [];
  const fields: OAuth1Field[] = [];
  for (const piece of query.split('&')) {
    if (piece === '') continue;
    const eq = piece.indexOf('=');
    const rawName = eq === -1 ? piece : piece.slice(0, eq);
    const rawValue = eq === -1 ? '' : piece.slice(eq + 1);
    // RFC 5849 §3.4.1.3.1 parses the query component as application/x-www-form-urlencoded (`+` is space).
    fields.push({
      name: decodePercentUtf8(rawName, true),
      value: decodePercentUtf8(rawValue, true)
    });
  }
  return fields;
}

function buildOAuthParams(input: SignOAuth1Input, timestamp: string): OAuth1Field[] {
  const params: OAuth1Field[] = [{ name: 'oauth_consumer_key', value: input.consumerKey }];
  if (input.token !== undefined && input.token !== '') {
    params.push({ name: 'oauth_token', value: input.token });
  }
  params.push(
    { name: 'oauth_signature_method', value: input.signatureMethod },
    { name: 'oauth_timestamp', value: timestamp },
    { name: 'oauth_nonce', value: input.nonce }
  );
  if (input.includeVersion !== false) {
    params.push({ name: 'oauth_version', value: '1.0' });
  }
  if (input.bodyHash !== undefined) {
    params.push({ name: 'oauth_body_hash', value: input.bodyHash });
  }
  return params;
}

/** Constructs the RFC 5849 §3.4.1.1 signature base string for an OAuth 1.0 request. */
export function buildOAuth1BaseString(
  method: string,
  parsedUrl: URL,
  oauthParams: readonly OAuth1Field[],
  formFields: readonly OAuth1Field[] = []
): string {
  const baseStringUri = `${parsedUrl.protocol}//${parsedUrl.host}${parsedUrl.pathname}`;
  const allParams = [...parseQueryFields(parsedUrl.search), ...formFields, ...oauthParams].filter(
    field => field.name !== 'oauth_signature'
  );

  const encoded = allParams
    .map((field): [string, string] => [encodeRfc3986(field.name), encodeRfc3986(field.value)])
    .sort(([nameA, valA], [nameB, valB]) => {
      const byName = codePointCompare(nameA, nameB);
      return byName !== 0 ? byName : codePointCompare(valA, valB);
    });

  const normalizedParams = encoded.map(([name, value]) => `${name}=${value}`).join('&');
  return [
    encodeRfc3986(method.toUpperCase()),
    encodeRfc3986(baseStringUri),
    encodeRfc3986(normalizedParams)
  ].join('&');
}

function validateOAuth1Input(
  input: SignOAuth1Input
): { ok: true; parsedUrl: URL; timestamp: string } | SigningFailure {
  if (!isValidHttpMethod(input.method)) {
    return { ok: false, message: 'The HTTP method is not valid for OAuth 1.0 signing.' };
  }
  if (input.url !== input.url.trim() || hasControlChars(input.url) || !URL.canParse(input.url)) {
    return { ok: false, message: 'The request URL is not a valid HTTP or HTTPS address.' };
  }
  const parsedUrl = new URL(input.url);
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return { ok: false, message: 'OAuth 1.0 signing only supports http and https URLs.' };
  }
  if (input.signatureMethod === 'PLAINTEXT' && parsedUrl.protocol !== 'https:') {
    return {
      ok: false,
      message: 'PLAINTEXT OAuth 1.0 signatures are only allowed over HTTPS.'
    };
  }
  if (input.consumerKey === '' || hasControlChars(input.consumerKey)) {
    return {
      ok: false,
      message: 'The OAuth 1.0 consumer key must be non-empty and free of control characters.'
    };
  }
  if (input.consumerSecret === '') {
    return { ok: false, message: 'The OAuth 1.0 consumer secret or private key is required.' };
  }
  if (input.token !== undefined && hasControlChars(input.token)) {
    return { ok: false, message: 'The OAuth 1.0 token must not contain control characters.' };
  }
  if (input.nonce === '' || hasControlChars(input.nonce)) {
    return {
      ok: false,
      message: 'The OAuth 1.0 nonce must be non-empty and free of control characters.'
    };
  }
  if (input.bodyHash !== undefined && hasControlChars(input.bodyHash)) {
    return { ok: false, message: 'The OAuth 1.0 body hash must not contain control characters.' };
  }
  if (input.realm !== undefined && !isSafeHeaderText(input.realm)) {
    return {
      ok: false,
      message: 'The OAuth 1.0 realm contains characters that cannot be sent in an HTTP header.'
    };
  }
  const timestamp = normalizeTimestamp(input.timestamp);
  if (!timestamp.ok) return timestamp;
  return { ok: true, parsedUrl, timestamp: timestamp.value };
}

function computeSignature(
  signatureMethod: OAuth1SignatureMethod,
  baseString: string,
  consumerSecret: string,
  tokenSecret: string | undefined
): { ok: true; signature: string } | SigningFailure {
  const sharedKey = (): string =>
    `${encodeRfc3986(consumerSecret)}&${encodeRfc3986(tokenSecret ?? '')}`;
  switch (signatureMethod) {
    case 'HMAC-SHA1':
      return {
        ok: true,
        signature: createHmac('sha1', sharedKey()).update(baseString, 'utf8').digest('base64')
      };
    case 'HMAC-SHA256':
      return {
        ok: true,
        signature: createHmac('sha256', sharedKey()).update(baseString, 'utf8').digest('base64')
      };
    case 'PLAINTEXT':
      // The PLAINTEXT signature is the raw encoded secrets and is as secret as its key.
      return { ok: true, signature: sharedKey() };
    case 'RSA-SHA1': {
      const parsedKey = parsePemPrivateKey(consumerSecret);
      if (!parsedKey.ok) return parsedKey;
      if (parsedKey.key.asymmetricKeyType !== 'rsa') {
        return { ok: false, message: 'RSA-SHA1 requires an RSA PEM private key.' };
      }
      try {
        const sig = sign('sha1', Buffer.from(baseString, 'utf8'), parsedKey.key).toString('base64');
        return { ok: true, signature: sig };
      } catch {
        return { ok: false, message: 'The RSA private key could not sign the OAuth 1.0 request.' };
      }
    }
    default:
      return signatureMethod satisfies never;
  }
}

function formatAuthorizationHeader(
  oauthParams: readonly OAuth1Field[],
  realm: string | undefined
): SignedHeader {
  const parts: string[] = [];
  if (realm !== undefined) {
    // RFC 5849 §3.5.1: realm uses HTTP quoted-string syntax, not percent-encoding.
    parts.push(`realm="${escapeQuotedString(realm)}"`);
  }
  for (const field of oauthParams) {
    parts.push(`${encodeRfc3986(field.name)}="${encodeRfc3986(field.value)}"`);
  }
  return { name: 'Authorization', value: `OAuth ${parts.join(', ')}` };
}

/** Signs a single HTTP request according to RFC 5849 (OAuth 1.0). */
export function signOAuth1(input: SignOAuth1Input): OAuth1SignResult {
  const validated = validateOAuth1Input(input);
  if (!validated.ok) return validated;

  const oauthParams = buildOAuthParams(input, validated.timestamp);
  const baseString = buildOAuth1BaseString(
    input.method,
    validated.parsedUrl,
    oauthParams,
    input.formFields
  );
  const signed = computeSignature(
    input.signatureMethod,
    baseString,
    input.consumerSecret,
    input.tokenSecret
  );
  if (!signed.ok) return signed;

  const signedParams: OAuth1Field[] = [
    ...oauthParams,
    { name: 'oauth_signature', value: signed.signature }
  ];

  switch (input.placement) {
    case 'header':
      return {
        ok: true,
        placement: 'header',
        header: formatAuthorizationHeader(signedParams, input.realm)
      };
    case 'query':
      return { ok: true, placement: 'query', params: signedParams };
    case 'form':
      return { ok: true, placement: 'form', fields: signedParams };
    default:
      return input.placement satisfies never;
  }
}
