import { createHash, createHmac } from 'node:crypto';
import { isHeaderValue } from '@ext/http/shared/headers';
import {
  codePointCompare,
  encodeRfc3986,
  hasControlChars,
  isSafeHeaderText,
  isValidHeaderName,
  isValidHttpMethod,
  type SignedHeader,
  type SigningFailure
} from './common';

export interface AwsSignInput {
  method: string;
  url: string;
  headers: readonly SignedHeader[];
  /** Lowercase or uppercase 64-char hex SHA-256 hash of the payload, or `'UNSIGNED-PAYLOAD'`. */
  payloadHash: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  region: string;
  service: string;
  /** Current time in milliseconds since the Unix epoch (e.g. `Date.now()`). */
  now: number;
}

export type AwsSignResult =
  | {
      ok: true;
      /**
       * The address to send the request to. It names the same thing as the given one, with everything encoded that may be: signers
       * and servers read a raw `(` or `+` in different ways, and the signature is only right for one of them.
       */
      url: string;
      /** They replace headers of the same name. */
      headers: SignedHeader[];
    }
  | SigningFailure;

const UNSIGNED_PAYLOAD = 'UNSIGNED-PAYLOAD';
const SHA256_HEX = /^[0-9a-fA-F]{64}$/;
/** Scope tokens (`accessKeyId`, `region`, `service`) sit inside `Credential=a/b/c/d/aws4_request` and must not inject delimiters. */
const CREDENTIAL_SEGMENT = /^[\x21-\x7e]+$/;

/** Headers that a proxy on the way may change, which would break the signature. */
const NOT_SIGNED = [
  'connection',
  'expect',
  'keep-alive',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'user-agent',
  'x-amzn-trace-id'
];

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function formatAmzTimestamps(
  now: number
): { ok: true; amzDate: string; dateStamp: string } | SigningFailure {
  if (!Number.isFinite(now)) {
    return { ok: false, message: 'The signing timestamp must be a valid finite number.' };
  }
  const date = new Date(now);
  const year = date.getUTCFullYear();
  if (Number.isNaN(year) || year < 0 || year > 9999) {
    return { ok: false, message: 'The signing timestamp is out of the supported date range.' };
  }
  const pad2 = (value: number): string => String(value).padStart(2, '0');
  const dateStamp = `${String(year).padStart(4, '0')}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}`;
  const timeStamp = `${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}`;
  return { ok: true, amzDate: `${dateStamp}T${timeStamp}Z`, dateStamp };
}

function validateScopeToken(value: string, label: string): SigningFailure | undefined {
  if (
    value === '' ||
    !CREDENTIAL_SEGMENT.test(value) ||
    value.includes('/') ||
    value.includes(',')
  ) {
    return {
      ok: false,
      message: `The AWS ${label} must be non-empty ASCII without spaces, slashes, commas, or control characters.`
    };
  }
  return undefined;
}

function parseAddress(rawUrl: string): { ok: true; url: URL } | SigningFailure {
  if (rawUrl !== rawUrl.trim() || hasControlChars(rawUrl) || !URL.canParse(rawUrl)) {
    return { ok: false, message: 'The request URL is not a valid HTTP or HTTPS address.' };
  }
  const url = new URL(rawUrl);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, message: 'AWS Signature V4 only supports http and https URLs.' };
  }
  return { ok: true, url };
}

const UNRESERVED_BYTE = /[A-Za-z0-9\-._~]/;
const ESCAPE_OR_RESERVED = /%([0-9a-fA-F]{2})|%|[^A-Za-z0-9\-._~%]+/g;

/** Every character that is not unreserved as `%XX`. What is encoded already stays the same bytes, valid UTF-8 or not. */
const strictlyEncoded = (text: string): string =>
  text.replace(ESCAPE_OR_RESERVED, (match: string, hex: string | undefined) => {
    if (hex === undefined) return encodeRfc3986(match);
    const character = String.fromCharCode(parseInt(hex, 16));
    return UNRESERVED_BYTE.test(character) ? character : match.toUpperCase();
  });

function queryPairs(search: string): [string, string][] {
  return search
    .slice(1)
    .split('&')
    .filter(pair => pair !== '')
    .map(pair => {
      const [name, ...rest] = pair.replaceAll('+', '%20').split('=');
      return [strictlyEncoded(name), strictlyEncoded(rest.join('='))];
    });
}

function canonicalUri(path: string, isS3: boolean): string {
  if (isS3) return path;
  const named = path.split('/').filter(segment => segment !== '');
  if (named.length === 0) return '/';
  return `/${named.map(encodeRfc3986).join('/')}${path.endsWith('/') ? '/' : ''}`;
}

const canonicalQueryString = (pairs: readonly [string, string][]): string =>
  [...pairs]
    .sort(([nameA, a], [nameB, b]) => codePointCompare(nameA, nameB) || codePointCompare(a, b))
    .map(pair => pair.join('='))
    .join('&');

function normalizeHeaderValue(value: string): string {
  return value.trim().replace(/[ \t]+/g, ' ');
}

function buildCanonicalHeaders(
  inputHeaders: readonly SignedHeader[],
  host: string,
  addedHeaders: readonly SignedHeader[]
): { ok: true; canonicalHeaders: string; signedHeaders: string } | SigningFailure {
  const replaced = new Set([...NOT_SIGNED, 'authorization', 'host']);
  for (const header of addedHeaders) {
    replaced.add(header.name.toLowerCase());
  }

  const grouped = new Map<string, string[]>();
  const addEntry = (name: string, value: string): void => {
    const key = name.toLowerCase();
    const list = grouped.get(key);
    const normalized = normalizeHeaderValue(value);
    if (list) list.push(normalized);
    else grouped.set(key, [normalized]);
  };

  for (const header of inputHeaders) {
    if (!isValidHeaderName(header.name)) {
      return { ok: false, message: 'A request header name contains invalid characters.' };
    }
    if (!isHeaderValue(header.value)) {
      return {
        ok: false,
        message: `The value of header "${header.name}" contains characters that cannot be sent in an HTTP header.`
      };
    }
    if (replaced.has(header.name.toLowerCase())) continue;
    addEntry(header.name, header.value);
  }

  addEntry('host', host);
  for (const header of addedHeaders) {
    addEntry(header.name, header.value);
  }

  const sortedNames = [...grouped.keys()].sort(codePointCompare);
  const canonicalHeaders = sortedNames
    .map(name => `${name}:${(grouped.get(name) ?? []).join(',')}\n`)
    .join('');
  return { ok: true, canonicalHeaders, signedHeaders: sortedNames.join(';') };
}

function normalizePayloadHash(payloadHash: string): { ok: true; value: string } | SigningFailure {
  if (payloadHash === UNSIGNED_PAYLOAD) {
    return { ok: true, value: UNSIGNED_PAYLOAD };
  }
  if (SHA256_HEX.test(payloadHash)) {
    return { ok: true, value: payloadHash.toLowerCase() };
  }
  return {
    ok: false,
    message: 'The AWS payload hash must be a 64-character SHA-256 hex digest or "UNSIGNED-PAYLOAD".'
  };
}

/** Computes AWS Signature Version 4 signing headers for a single HTTP request. */
export function signAws(input: AwsSignInput): AwsSignResult {
  if (!isValidHttpMethod(input.method)) {
    return { ok: false, message: 'The HTTP method is not valid for AWS signing.' };
  }
  const address = parseAddress(input.url);
  if (!address.ok) return address;
  const { url } = address;
  const path = url.pathname.split('/').map(strictlyEncoded).join('/');
  const query = queryPairs(url.search);

  const scopeError =
    validateScopeToken(input.accessKeyId, 'access key ID') ??
    validateScopeToken(input.region, 'region') ??
    validateScopeToken(input.service, 'service');
  if (scopeError) return scopeError;

  if (input.secretAccessKey === '') {
    return { ok: false, message: 'A non-empty AWS secret access key is required.' };
  }
  if (input.sessionToken !== undefined && !isSafeHeaderText(input.sessionToken)) {
    return {
      ok: false,
      message: 'The AWS session token contains characters that cannot be sent in an HTTP header.'
    };
  }
  const normalizedPayload = normalizePayloadHash(input.payloadHash);
  if (!normalizedPayload.ok) return normalizedPayload;

  const timestamps = formatAmzTimestamps(input.now);
  if (!timestamps.ok) return timestamps;

  const isS3 = input.service === 's3';
  const hasPayloadHeader = input.headers.some(
    header => header.name.toLowerCase() === 'x-amz-content-sha256'
  );
  const addedHeaders: SignedHeader[] = [{ name: 'X-Amz-Date', value: timestamps.amzDate }];
  if (isS3 || normalizedPayload.value === UNSIGNED_PAYLOAD || hasPayloadHeader) {
    addedHeaders.push({ name: 'X-Amz-Content-Sha256', value: normalizedPayload.value });
  }
  if (input.sessionToken !== undefined && input.sessionToken !== '') {
    addedHeaders.push({ name: 'X-Amz-Security-Token', value: input.sessionToken });
  }

  const headerResult = buildCanonicalHeaders(input.headers, url.host, addedHeaders);
  if (!headerResult.ok) return headerResult;

  const canonicalRequest = [
    input.method,
    canonicalUri(path, isS3),
    canonicalQueryString(query),
    headerResult.canonicalHeaders,
    headerResult.signedHeaders,
    normalizedPayload.value
  ].join('\n');

  const credentialScope = `${timestamps.dateStamp}/${input.region}/${input.service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    timestamps.amzDate,
    credentialScope,
    sha256Hex(canonicalRequest)
  ].join('\n');

  const kDate = hmacSha256(`AWS4${input.secretAccessKey}`, timestamps.dateStamp);
  const kRegion = hmacSha256(kDate, input.region);
  const kService = hmacSha256(kRegion, input.service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = hmacSha256(kSigning, stringToSign).toString('hex');

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${headerResult.signedHeaders}, Signature=${signature}`;

  return {
    ok: true,
    url: `${url.origin}${path}${query.length > 0 ? `?${query.map(pair => pair.join('=')).join('&')}` : ''}`,
    headers: [...addedHeaders, { name: 'Authorization', value: authorization }]
  };
}
