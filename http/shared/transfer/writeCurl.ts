import { NO_SOCKET_COMMAND } from '@ext/http/shared/socketRequest';
import type {
  HttpAuth,
  HttpBody,
  HttpField,
  HttpRequestTemplate
} from '@ext/http/shared/collection.types';
import { isHeaderValue } from '@ext/http/shared/headers';
import { usedSignIn } from '@ext/http/shared/signIn';
import type { CurlExportResult, ExportNote } from './importResult';
import { encodeTemplateQueryPart, splitUrlQueryAndFragment } from './textHelpers';

/** Matches RFC 9110 header/method tokens; rejects `@file`, whitespace, colons and control bytes. */
export const HTTP_TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
/** Matches plain `type/subtype` media types so multipart `;type=` cannot inject extra attributes. */
const PLAIN_MEDIA_TYPE = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*$/;
const GLOB_CHARS = /[{}[\]]/;

export function hasControlChar(value: string, allowTab = false): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (allowTab && code === 9) continue;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Quotes a value for POSIX shells with single quotes so no character sequence can end quoting
 * or trigger shell expansion or command execution.
 */
export function quotePosix(value: string): string {
  const safe = value.replaceAll('\0', '');
  return `'${safe.replaceAll("'", "'\\''")}'`;
}

export function checkUrlScheme(url: string): string | undefined {
  const trimmed = url.trim();
  const schemeWithSlashes = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(trimmed);
  if (schemeWithSlashes) {
    const scheme = schemeWithSlashes[1].toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') {
      return `Unsupported URL scheme "${schemeWithSlashes[1]}": only http and https can be exported.`;
    }
    return undefined;
  }
  // Reject non-http schemes without `//` (such as `javascript:` or `file:/`), while allowing `host:port`.
  const bareScheme = /^([A-Za-z][A-Za-z0-9+.-]*):([^/?#]*)/.exec(trimmed);
  if (bareScheme) {
    const afterColon = bareScheme[2];
    const isPort = /^[0-9]+$/.test(afterColon);
    if (!isPort) {
      const scheme = bareScheme[1].toLowerCase();
      if (scheme !== 'http' && scheme !== 'https') {
        return `Unsupported URL scheme "${bareScheme[1]}": only http and https can be exported.`;
      }
    }
  }
  return undefined;
}

export function validateAuth(auth: HttpAuth | undefined): string | undefined {
  if (!auth) return undefined;
  switch (auth.kind) {
    case 'basic':
      if (hasControlChar(auth.username) || hasControlChar(auth.password)) {
        return 'Basic authentication credentials cannot contain control characters.';
      }
      return undefined;
    case 'bearer':
      if (hasControlChar(auth.token)) {
        return 'Bearer token cannot contain control characters.';
      }
      return undefined;
    case 'api-key':
      if (hasControlChar(auth.name) || hasControlChar(auth.value)) {
        return 'API key authentication cannot contain control characters.';
      }
      return undefined;
    case 'digest':
      if (hasControlChar(auth.username) || hasControlChar(auth.password)) {
        return 'Digest credentials cannot contain control characters.';
      }
      return undefined;
    case 'ntlm':
      return [auth.username, auth.password, auth.domain].some(value => hasControlChar(value))
        ? 'NTLM credentials cannot contain control characters.'
        : undefined;
    case 'aws':
      return [
        auth.accessKeyId,
        auth.secretAccessKey,
        auth.sessionToken,
        auth.region,
        auth.service
      ].some(value => hasControlChar(value))
        ? 'The AWS sign-in cannot contain control characters.'
        : undefined;
    case 'none':
    case 'inherit':
    case 'oauth2':
    case 'jwt':
    case 'oauth1':
    case 'unsupported':
      return undefined;
    default:
      return auth satisfies never;
  }
}

export function formatPlainDecimalSeconds(timeoutMs: number): string {
  if (timeoutMs === 0) return '0';
  const seconds = timeoutMs / 1000;
  if (seconds >= 1e15) return BigInt(Math.trunc(seconds)).toString();
  return seconds.toFixed(9).replace(/\.?0+$/, '');
}

export function plainMediaType(contentType: string | undefined): string | undefined {
  if (!contentType) return undefined;
  const trimmed = contentType.trim();
  return PLAIN_MEDIA_TYPE.test(trimmed) ? trimmed : undefined;
}

function isSafeFormValue(value: string): boolean {
  return (
    !value.startsWith('@') &&
    !value.startsWith('<') &&
    !value.startsWith('(') &&
    !value.includes(';') &&
    !value.includes('"')
  );
}

export function appendQueryParams(
  baseUrl: string,
  params: readonly HttpField[],
  extraQuery?: { name: string; value: string }
): string {
  const pairs: string[] = [];
  for (const param of params) {
    if (param.enabled === false) continue;
    if (param.name === '' && param.value === '') continue;
    pairs.push(`${encodeTemplateQueryPart(param.name)}=${encodeTemplateQueryPart(param.value)}`);
  }
  if (extraQuery) {
    pairs.push(
      `${encodeTemplateQueryPart(extraQuery.name)}=${encodeTemplateQueryPart(extraQuery.value)}`
    );
  }
  if (pairs.length === 0) return baseUrl;
  const { beforeQuery, query, fragment } = splitUrlQueryAndFragment(baseUrl);
  const combined =
    query === undefined
      ? pairs.join('&')
      : query === ''
        ? pairs.join('&')
        : `${query}&${pairs.join('&')}`;
  return `${beforeQuery}?${combined}${fragment}`;
}

export function hasEnabledContentType(headers: readonly HttpField[]): boolean {
  return headers.some(
    header => header.enabled !== false && header.name.trim().toLowerCase() === 'content-type'
  );
}

function appendBodyArgs(
  body: HttpBody | undefined,
  headers: readonly HttpField[],
  args: string[],
  notes: ExportNote[]
): void {
  if (!body) return;
  const hasType = hasEnabledContentType(headers);
  switch (body.kind) {
    case 'json':
      if (!hasType) args.push(`-H ${quotePosix('Content-Type: application/json')}`);
      args.push(`--data-raw ${quotePosix(body.text)}`);
      return;
    case 'text':
      if (!hasType && body.contentType) {
        if (isHeaderValue(body.contentType)) {
          args.push(`-H ${quotePosix(`Content-Type: ${body.contentType}`)}`);
        } else {
          notes.push({ kind: 'content-type-dropped', name: 'body' });
        }
      }
      args.push(`--data-raw ${quotePosix(body.text)}`);
      return;
    case 'form':
      for (const field of body.fields) {
        if (field.enabled === false) continue;
        // cURL's `--data-urlencode name=value` encodes only the value, never the name.
        args.push(
          `--data-urlencode ${quotePosix(`${encodeTemplateQueryPart(field.name)}=${field.value}`)}`
        );
      }
      return;
    case 'multipart': {
      const unknown = body.parts.filter(({ kind }) => kind === 'unsupported').length;
      if (unknown > 0) notes.push({ kind: 'unsupported-parts-omitted', count: unknown });
      for (const part of body.parts) {
        if (part.kind === 'unsupported' || part.enabled === false) continue;
        const hasDeclaredType = part.contentType !== undefined && part.contentType.trim() !== '';
        const mediaType = plainMediaType(part.contentType);
        // cURL ends the name at the first `=`: the rest of such a name would be read as `@file`.
        const isPlainName = !part.name.includes('=');
        if (!isPlainName) notes.push({ kind: 'multipart-part-name-equals', name: part.name });
        if (part.kind === 'text') {
          if (isPlainName && mediaType && isSafeFormValue(part.value)) {
            args.push(`-F ${quotePosix(`${part.name}=${part.value};type=${mediaType}`)}`);
          } else {
            if (hasDeclaredType) notes.push({ kind: 'content-type-dropped', name: part.name });
            args.push(`--form-string ${quotePosix(`${part.name}=${part.value}`)}`);
          }
        } else if (isPlainName) {
          // Local file paths are never exported into cURL commands.
          if (hasDeclaredType && !mediaType) {
            notes.push({ kind: 'content-type-dropped', name: part.name });
          }
          const suffix = mediaType ? `;type=${mediaType}` : '';
          args.push(`-F ${quotePosix(`${part.name}=@${suffix}`)}`);
        }
      }
      return;
    }
    case 'file':
      if (!hasType && body.contentType) {
        if (isHeaderValue(body.contentType)) {
          args.push(`-H ${quotePosix(`Content-Type: ${body.contentType}`)}`);
        } else {
          notes.push({ kind: 'content-type-dropped', name: 'body' });
        }
      }
      args.push(`--data-binary ${quotePosix('@')}`);
      return;
    case 'unsupported':
      notes.push({ kind: 'unsupported-body-omitted' });
      return;
    default:
      body satisfies never;
  }
}

/**
 * Names the method only where cURL would choose another: `-X` also holds for the request after a redirect, so a POST would be
 * posted again to the page it leads to, and `-X HEAD` waits for a body that never comes.
 */
function methodArgs(method: string, bodyArgs: readonly string[]): string[] {
  const sendsData = bodyArgs.some(arg => arg.startsWith('--data') || arg.startsWith('-F '));
  if (method === (sendsData ? 'POST' : 'GET')) return [];
  if (method === 'HEAD' && !sendsData) return ['--head'];
  return [`-X ${quotePosix(method)}`];
}

/**
 * Exports one Darang request as a POSIX-quoted cURL command, keeping secrets as `{{references}}`.
 * Does not refuse literal credentials: the caller prompts the user before exporting.
 */
export function writeCurl(request: HttpRequestTemplate): CurlExportResult {
  if (request.socket) return { ok: false, message: NO_SOCKET_COMMAND };
  const schemeError = checkUrlScheme(request.url);
  if (schemeError) return { ok: false, message: schemeError };

  const method = request.method.trim() || 'GET';
  if (hasControlChar(method) || !HTTP_TOKEN.test(method)) {
    return { ok: false, message: 'Request method contains invalid or control characters.' };
  }

  const authError = validateAuth(request.auth);
  if (authError) return { ok: false, message: authError };

  const notes: ExportNote[] = [];
  const bodyNotes: ExportNote[] = [];
  const bodyArgs: string[] = [];
  appendBodyArgs(request.body, request.headers, bodyArgs, bodyNotes);

  const args = methodArgs(method, bodyArgs);
  if (request.settings?.followRedirects !== false) args.push('-L');
  if (
    request.settings?.timeoutMs !== undefined &&
    Number.isFinite(request.settings.timeoutMs) &&
    request.settings.timeoutMs >= 0
  ) {
    args.push(`--max-time ${formatPlainDecimalSeconds(request.settings.timeoutMs)}`);
  }

  let extraQuery: { name: string; value: string } | undefined;
  const auth = usedSignIn(request);
  if (auth) {
    switch (auth.kind) {
      case 'basic':
      case 'digest':
      case 'ntlm': {
        const domain = auth.kind === 'ntlm' && auth.domain !== '' ? `${auth.domain}\\` : '';
        const account = domain + auth.username;
        if (account.includes(':')) {
          notes.push({ kind: 'basic-username-colon' });
        } else {
          if (auth.kind !== 'basic') args.push(`--${auth.kind}`);
          args.push(`-u ${quotePosix(`${account}:${auth.password}`)}`);
        }
        break;
      }
      case 'bearer':
        args.push(`--oauth2-bearer ${quotePosix(auth.token)}`);
        break;
      case 'api-key':
        if (auth.placement === 'header') {
          const keyName = auth.name.trim();
          if (HTTP_TOKEN.test(keyName)) {
            args.push(`-H ${quotePosix(`${keyName}: ${auth.value}`)}`);
          } else {
            notes.push({ kind: 'header-dropped', name: auth.name });
          }
        } else {
          extraQuery = { name: auth.name, value: auth.value };
        }
        break;
      case 'aws':
        // cURL takes a colon for the end of each.
        if ([auth.accessKeyId, auth.region, auth.service].some(part => part.includes(':'))) {
          notes.push({ kind: 'signed-sign-in-omitted' });
          break;
        }
        args.push(
          `--aws-sigv4 ${quotePosix(`aws:amz:${auth.region}:${auth.service}`)}`,
          `-u ${quotePosix(`${auth.accessKeyId}:${auth.secretAccessKey}`)}`
        );
        if (auth.sessionToken !== '') {
          args.push(`-H ${quotePosix(`X-Amz-Security-Token: ${auth.sessionToken}`)}`);
        }
        break;
      case 'jwt':
      case 'oauth1':
        notes.push({ kind: 'signed-sign-in-omitted' });
        break;
      case 'oauth2':
        notes.push({ kind: 'oauth2-omitted' });
        break;
      case 'unsupported':
        notes.push({ kind: 'unsupported-auth-omitted' });
        break;
      case 'none':
      case 'inherit':
        break;
      default:
        auth satisfies never;
    }
  }

  for (const header of request.headers) {
    if (header.enabled === false) continue;
    const name = header.name.trim();
    if (!HTTP_TOKEN.test(name)) {
      notes.push({ kind: 'header-dropped', name: header.name });
      continue;
    }
    if (hasControlChar(header.value, true)) {
      return { ok: false, message: `Header "${name}" contains control characters.` };
    }
    // cURL picks the boundary between the parts, and a typed content type would name another one.
    if (request.body?.kind === 'multipart' && name.toLowerCase() === 'content-type') continue;
    const line = header.value === '' ? `${name};` : `${name}: ${header.value}`;
    args.push(`-H ${quotePosix(line)}`);
  }

  args.push(...bodyArgs);
  notes.push(...bodyNotes);

  const fullUrl = appendQueryParams(request.url, request.params, extraQuery);
  if (GLOB_CHARS.test(fullUrl)) args.push('--globoff');
  args.push(`--url ${quotePosix(fullUrl)}`);

  const command = args.length === 1 ? `curl ${args[0]}` : `curl ${args.join(' \\\n  ')}`;
  return { ok: true, command, notes };
}
