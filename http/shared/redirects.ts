import { isCredential, type OutgoingHeader } from './headers';
import { secretNamesIn, withSpans, type MarkedText } from './markedText';
import { filesNeedApproval, originOf, secretsToApprove, type OriginTrust } from './origins';
import type { SecretFinder } from './secretFinder';

export const MAX_REDIRECTS = 10;

/** What the redirect rules need to know of a body; the engine keeps the body itself. */
export interface BodySummary {
  secrets: readonly string[];
  hasFiles: boolean;
}

export interface HopRequest {
  method: string;
  url: MarkedText;
  /** What the user and the sign-in set. The engine adds the cookie jar's and its own headers per hop. */
  headers: readonly OutgoingHeader[];
  body?: BodySummary;
  usesClientCertificate: boolean;
  /** Names of values that may be in what it carries on, where no mark says so. */
  mayHold?: readonly string[];
  /** A signature proves the key it was made with, so it goes no further than the origin that was approved for it. */
  signature?: 'header' | 'query';
}

export interface RedirectInput {
  request: HopRequest;
  status: number;
  /** The reply's `Location`, as Node gives it: one character per byte. */
  location: string | undefined;
  /** How many redirects this send has followed already. */
  redirectCount: number;
  trust: OriginTrust;
  allowsInsecureRedirect: boolean;
  /** Only to the origins the environment trusts: nobody is there who could be shown another one. */
  staysAtOrigin?: boolean;
  /** The server wrote the address, so a secret it repeats has no mark yet. */
  findSecrets: SecretFinder;
}

export type RedirectStop =
  | 'too-many-redirects'
  | 'invalid-location'
  | 'unsupported-scheme'
  | 'credentials-in-url'
  | 'https-to-http'
  | 'other-origin';

export type RedirectDecision =
  /** Not a redirect: this is the reply. */
  | { kind: 'final' }
  | {
      kind: 'follow';
      request: HopRequest;
      isNewOrigin: boolean;
      /** Headers taken out, for the list of hops. */
      droppedHeaders: string[];
    }
  | { kind: 'stop'; reason: RedirectStop }
  /** Nothing may be sent until the user agrees. Then decide again, with the approval in `trust`. */
  | { kind: 'ask'; origin: string; url: MarkedText; secrets: string[]; sendsFiles: boolean };

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const BODY_HEADERS = new Set([
  'content-type',
  'content-encoding',
  'content-language',
  'content-location'
]);

/**
 * Browsers read the raw bytes of `Location` as UTF-8; encoding each byte does the same. Parsing drops tabs, so one within
 * a secret would hide it from whoever looks for it before.
 */
const encodeBytes = (location: string): string =>
  location
    .replaceAll('\t', '')
    .replace(
      /[\x80-\xff]/g,
      byte => `%${byte.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`
    );

/** What to do with a reply that may be a redirect. */
export function decideRedirect(input: RedirectInput): RedirectDecision {
  const { request, status, location, trust } = input;
  if (!REDIRECT_STATUSES.has(status) || location === undefined) return { kind: 'final' };
  if (input.redirectCount >= MAX_REDIRECTS) return { kind: 'stop', reason: 'too-many-redirects' };

  const encoded = encodeBytes(location);
  if (!URL.canParse(encoded, request.url.text)) return { kind: 'stop', reason: 'invalid-location' };
  const next = new URL(encoded, request.url.text);
  next.hash = '';
  const origin = originOf(next.href);
  if (origin === undefined) return { kind: 'stop', reason: 'unsupported-scheme' };
  if (next.username !== '' || next.password !== '') {
    return { kind: 'stop', reason: 'credentials-in-url' };
  }
  const isDowngrade = request.url.text.startsWith('https:') && next.protocol === 'http:';
  if (isDowngrade && !input.allowsInsecureRedirect)
    return { kind: 'stop', reason: 'https-to-http' };

  const isNewOrigin = origin !== originOf(request.url.text);
  if (input.staysAtOrigin && isNewOrigin) {
    return { kind: 'stop', reason: 'other-origin' };
  }
  const method = request.method.toUpperCase();
  const isPostRewrite = (status === 301 || status === 302) && method === 'POST';
  const dropsBody = status === 303 || isPostRewrite;
  const becomesGet = isPostRewrite || (status === 303 && method !== 'HEAD');
  const body = dropsBody ? undefined : request.body;
  const isDropped = (header: OutgoingHeader): boolean =>
    (dropsBody && BODY_HEADERS.has(header.name.toLowerCase())) ||
    (isNewOrigin && (isCredential(header) || header.value.secrets.length > 0));
  const headers = request.headers.filter(header => !isDropped(header));
  const url = markLocation(next.href, encoded, origin, input.findSecrets);

  const sent = new Set([
    ...secretNamesIn(url, ...headers.map(header => header.value)),
    ...(body?.secrets ?? []),
    ...(isNewOrigin ? (request.mayHold ?? []) : [])
  ]);
  const secrets = secretsToApprove(origin, [...sent], trust);
  const sendsFiles = isNewOrigin && body?.hasFiles === true && filesNeedApproval(origin, trust);
  if (secrets.length > 0 || sendsFiles) return { kind: 'ask', origin, url, secrets, sendsFiles };

  return {
    kind: 'follow',
    request: {
      method: becomesGet ? 'GET' : request.method,
      url,
      headers,
      body,
      mayHold: request.mayHold,
      usesClientCertificate: request.usesClientCertificate && !isNewOrigin,
      signature: isNewOrigin ? undefined : request.signature
    },
    isNewOrigin,
    droppedHeaders: [
      ...request.headers.filter(isDropped).map(header => header.name),
      ...(request.signature === 'header' && isNewOrigin ? ['Authorization'] : [])
    ]
  };
}

/** What a location says of the scheme and host. A scheme needs no slashes: `http:a.test` names a host too. */
const WRITTEN_HEAD = /^(?:[a-z][a-z0-9+.-]*:[/\\]*|[/\\]{2,})[^/\\?#]*/i;

/**
 * The next address with its secrets marked. Parsing can change a secret beyond recognition (a host is lower-cased), so
 * one that shows only in what the server wrote marks everything from where it may be: the path, or else the host.
 */
function markLocation(
  href: string,
  location: string,
  origin: string,
  findSecrets: SecretFinder
): MarkedText {
  const written = location.replace(/#.*$/s, '');
  const head = WRITTEN_HEAD.exec(written)?.[0] ?? '';
  const missing = (text: string, parsed: string): string[] => {
    const seen = new Set(secretNamesIn(findSecrets(parsed)));
    return secretNamesIn(findSecrets(text)).filter(name => !seen.has(name));
  };
  const inPath = missing(written.slice(head.length), href.slice(origin.length));
  const inHost = [
    ...missing(head, origin),
    ...missing(written, href).filter(name => !inPath.includes(name))
  ];
  return withSpans(
    href,
    [
      ...findSecrets(href).secrets,
      { start: origin.length, end: href.length, names: inPath },
      { start: href.indexOf('://') + 3, end: href.length, names: [...new Set(inHost)] }
    ].filter(span => span.names.length > 0)
  );
}
