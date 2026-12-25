import { baseNameOf } from '@ext/http/shared/fileGrants';
import { safeFileName } from '@ext/http/shared/fileName';
import type { RedirectStop } from '@ext/http/shared/redirects';
import type { HttpBodyProblem, HttpTimings, RequestProblem } from '@ext/http/shared/send.types';
import { formatBytesKB } from '@host/renderer/platform';

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** The colour goes with the number and its text, never instead of them. */
export function statusColor(status: number): string {
  if (status >= 400) return 'text-status-error';
  if (status >= 300) return 'text-status-warning';
  return status >= 200 ? 'text-status-success' : 'text-text-secondary';
}

export function redirectStopText(stop: RedirectStop): string {
  switch (stop) {
    case 'too-many-redirects':
      return 'There were too many redirects, so Darang stopped at this one. The server may be sending requests in a circle.';
    case 'invalid-location':
      return 'This redirect was not followed: it does not lead to a valid address.';
    case 'unsupported-scheme':
      return 'This redirect was not followed: it does not lead to an http:// or https:// address.';
    case 'credentials-in-url':
      return 'This redirect was not followed: its address holds a user name or a password.';
    case 'https-to-http':
      return 'This redirect was not followed: it leads from https:// to http://, where others on the network can read what is sent.';
    default:
      return stop satisfies never;
  }
}

export function bodyProblemText(problem: HttpBodyProblem): string {
  switch (problem.kind) {
    case 'too-large':
      return `The body is longer than ${formatBytesKB(problem.limit)}, so only its start was kept. Use "Send and download" to get all of it, or raise the limit in Settings.`;
    case 'incomplete':
      return `This is not the whole body. ${problem.message}`;
    case 'unknown-encoding':
      return `The body is compressed in a way Darang cannot read (${problem.encoding}). It is shown as it came.`;
    default:
      return problem satisfies never;
  }
}

/** Node's names for what is wrong with a certificate. */
const CERTIFICATE_PROBLEMS: Record<string, string> = {
  DEPTH_ZERO_SELF_SIGNED_CERT: 'it is self-signed',
  SELF_SIGNED_CERT_IN_CHAIN: 'it comes from an authority this computer does not trust',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'it comes from an authority this computer does not trust',
  UNABLE_TO_GET_ISSUER_CERT: 'it comes from an authority this computer does not trust',
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: 'it comes from an authority this computer does not trust',
  CERT_HAS_EXPIRED: 'it has expired',
  CERT_NOT_YET_VALID: 'it is not valid yet',
  ERR_TLS_CERT_ALTNAME_INVALID: 'it was issued for another name'
};

export const certificateProblemText = (problem: string): string =>
  `The certificate of this server would not have passed: ${CERTIFICATE_PROBLEMS[problem] ?? problem}. It was accepted because the environment does not check certificates.`;

export const TIMING_LABELS: readonly [keyof HttpTimings, string][] = [
  ['queued', 'Waited for its turn'],
  ['dns', 'Looked up the name'],
  ['connect', 'Connected'],
  ['tls', 'Secured the connection'],
  ['waiting', 'Waited for the reply'],
  ['download', 'Downloaded the body'],
  ['total', 'Total']
];

export const PROBLEM_PLACES: Record<RequestProblem['place'], string> = {
  method: 'Method',
  url: 'URL',
  header: 'Headers',
  body: 'Body',
  'sign-in': 'Sign-in',
  environment: 'Environment'
};

/** What to try after a failure, when its message does not say so itself. */
export function failureHint(message: string): string | undefined {
  if (/certificate/i.test(message)) {
    return 'If you trust this server, add its authority to the environment, or turn off certificate checks there.';
  }
  if (/accepts connections/.test(message)) {
    return 'Check that the server is running, and the port in the URL.';
  }
  if (/did not answer|could not be reached|cannot be reached|within \d+ ms/.test(message)) {
    return 'Check the address and your network. A proxy or a saved host may be needed to get there.';
  }
  return undefined;
}

/** `filename*=UTF-8''…`, for a name that is not plain ASCII. */
function encodedNameIn(disposition: string): string | undefined {
  const encoded = /(?:^|[;\s])filename\*\s*=\s*utf-8'[^']*'([^;\s]+)/i.exec(disposition)?.[1];
  try {
    return encoded && decodeURIComponent(encoded);
  } catch {
    // Not UTF-8 after all: there is mostly a plain name beside it.
    return undefined;
  }
}

const fileNameIn = (disposition: string): string | undefined =>
  encodedNameIn(disposition) ??
  /(?:^|[;\s])filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;\s]+))/i
    .exec(disposition)
    ?.slice(1)
    .find(name => name !== undefined && name !== '');

const EXTENSIONS: Record<string, string> = {
  'application/json': '.json',
  'application/pdf': '.pdf',
  'application/xml': '.xml',
  'text/csv': '.csv',
  'text/html': '.html',
  'text/plain': '.txt',
  'text/xml': '.xml',
  'image/svg+xml': '.svg'
};

function extensionFor(contentType: string | undefined): string {
  const type = (contentType ?? '').split(';')[0].trim().toLowerCase();
  return EXTENSIONS[type] ?? /^image\/([a-z]+)$/.exec(type)?.[1].replace(/^/, '.') ?? '';
}

/** The name a file is offered under: what the server calls it, else the end of the URL. */
export function suggestedFileName({
  url,
  disposition = '',
  contentType
}: {
  url: string;
  disposition?: string;
  contentType?: string;
}): string {
  const named = safeFileName(baseNameOf(fileNameIn(disposition) ?? ''), '');
  if (named !== '') return named;
  const last = url
    .replace(/^[a-z]+:\/\/[^/]*/i, '')
    .replace(/[?#].*$/s, '')
    .split('/')
    .at(-1);
  // A variable's name or a mask is no name for a file.
  const name = safeFileName(last && !/[{}•]/.test(last) ? baseNameOf(last) : '', 'reply');
  return name.includes('.') ? name : name + extensionFor(contentType);
}
