import type { HttpBody, HttpField, HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { isHeaderValue } from '@ext/http/shared/headers';
import { parseTemplate } from '@ext/http/shared/variables';

/** Matches RFC 9110 header field names; rejects `@file`, whitespace, colons and control bytes. */
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
/** Matches plain `type/subtype` media types so multipart `;type=` cannot inject extra attributes. */
const PLAIN_MEDIA_TYPE = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*$/;

/**
 * Quotes a value for POSIX shells with single quotes so no character sequence can end quoting
 * or trigger shell expansion or command execution.
 */
export function quotePosix(value: string): string {
  const safe = value.replaceAll('\0', '');
  return `'${safe.replaceAll("'", "'\\''")}'`;
}

function encodeQueryPart(template: string): string {
  return parseTemplate(template)
    .map(part => (part.kind === 'variable' ? `{{${part.name}}}` : encodeURIComponent(part.text)))
    .join('');
}

function plainMediaType(contentType: string | undefined): string | undefined {
  if (!contentType) return undefined;
  const trimmed = contentType.trim();
  return PLAIN_MEDIA_TYPE.test(trimmed) ? trimmed : undefined;
}

function isSafeFormValue(value: string): boolean {
  return (
    !value.startsWith('@') && !value.startsWith('<') && !value.includes(';') && !value.includes('"')
  );
}

function appendQueryParams(
  baseUrl: string,
  params: readonly HttpField[],
  extraQuery?: { name: string; value: string }
): string {
  const pairs: string[] = [];
  for (const param of params) {
    if (param.enabled === false) continue;
    if (param.name === '' && param.value === '') continue;
    pairs.push(`${encodeQueryPart(param.name)}=${encodeQueryPart(param.value)}`);
  }
  if (extraQuery) {
    pairs.push(`${encodeQueryPart(extraQuery.name)}=${encodeQueryPart(extraQuery.value)}`);
  }
  if (pairs.length === 0) return baseUrl;
  const separator = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${separator}${pairs.join('&')}`;
}

function hasEnabledContentType(headers: readonly HttpField[]): boolean {
  return headers.some(
    header => header.enabled !== false && header.name.trim().toLowerCase() === 'content-type'
  );
}

function appendBodyArgs(
  body: HttpBody | undefined,
  headers: readonly HttpField[],
  args: string[]
): void {
  if (!body) return;
  const hasType = hasEnabledContentType(headers);
  switch (body.kind) {
    case 'json':
      if (!hasType) args.push(`-H ${quotePosix('Content-Type: application/json')}`);
      args.push(`--data-raw ${quotePosix(body.text)}`);
      return;
    case 'text':
      if (!hasType && body.contentType && isHeaderValue(body.contentType)) {
        args.push(`-H ${quotePosix(`Content-Type: ${body.contentType}`)}`);
      }
      args.push(`--data-raw ${quotePosix(body.text)}`);
      return;
    case 'form':
      for (const field of body.fields) {
        if (field.enabled === false) continue;
        // cURL's `--data-urlencode name=value` encodes only the value, never the name.
        args.push(
          `--data-urlencode ${quotePosix(`${encodeQueryPart(field.name)}=${field.value}`)}`
        );
      }
      return;
    case 'multipart':
      for (const part of body.parts) {
        if (part.kind === 'unsupported' || part.enabled === false) continue;
        const mediaType = plainMediaType(part.contentType);
        // cURL ends the name at the first `=`: the rest of such a name would be read as `@file`.
        const isPlainName = !part.name.includes('=');
        if (part.kind === 'text') {
          if (isPlainName && mediaType && isSafeFormValue(part.value)) {
            args.push(`-F ${quotePosix(`${part.name}=${part.value};type=${mediaType}`)}`);
          } else {
            args.push(`--form-string ${quotePosix(`${part.name}=${part.value}`)}`);
          }
        } else if (isPlainName) {
          // Local file paths are never exported into cURL commands.
          const suffix = mediaType ? `;type=${mediaType}` : '';
          args.push(`-F ${quotePosix(`${part.name}=@${suffix}`)}`);
        }
      }
      return;
    case 'file':
      if (!hasType && body.contentType && isHeaderValue(body.contentType)) {
        args.push(`-H ${quotePosix(`Content-Type: ${body.contentType}`)}`);
      }
      args.push(`--data-binary ${quotePosix('@')}`);
      return;
    case 'unsupported':
      return;
    default:
      body satisfies never;
  }
}

/** Exports one Darang request as a POSIX-quoted cURL command, keeping secrets as `{{references}}`. */
export function writeCurl(request: HttpRequestTemplate): string {
  const args: string[] = [];
  const method = request.method.trim() || 'GET';
  const hasBody = request.body !== undefined && request.body.kind !== 'unsupported';
  if (method !== 'GET' || hasBody) {
    args.push(`-X ${quotePosix(method)}`);
  }

  if (request.settings?.followRedirects === true) {
    args.push('-L');
  }
  if (
    request.settings?.timeoutMs !== undefined &&
    Number.isFinite(request.settings.timeoutMs) &&
    request.settings.timeoutMs >= 0
  ) {
    args.push(`--max-time ${request.settings.timeoutMs / 1000}`);
  }

  let extraQuery: { name: string; value: string } | undefined;
  const { auth } = request;
  if (auth) {
    switch (auth.kind) {
      case 'basic':
        args.push(`-u ${quotePosix(`${auth.username}:${auth.password}`)}`);
        break;
      case 'bearer':
        args.push(`--oauth2-bearer ${quotePosix(auth.token)}`);
        break;
      case 'api-key':
        if (auth.placement === 'header') {
          const keyName = auth.name.trim();
          if (HEADER_NAME.test(keyName)) {
            args.push(`-H ${quotePosix(`${keyName}: ${auth.value}`)}`);
          }
        } else {
          extraQuery = { name: auth.name, value: auth.value };
        }
        break;
      case 'none':
      case 'inherit':
      case 'oauth2':
      case 'unsupported':
        break;
      default:
        auth satisfies never;
    }
  }

  for (const header of request.headers) {
    if (header.enabled === false) continue;
    const name = header.name.trim();
    if (!HEADER_NAME.test(name)) continue;
    const line = header.value === '' ? `${name};` : `${name}: ${header.value}`;
    args.push(`-H ${quotePosix(line)}`);
  }

  appendBodyArgs(request.body, request.headers, args);

  const fullUrl = appendQueryParams(request.url, request.params, extraQuery);
  args.push(`--url ${quotePosix(fullUrl)}`);

  return args.length === 1 ? `curl ${args[0]}` : `curl ${args.join(' \\\n  ')}`;
}
