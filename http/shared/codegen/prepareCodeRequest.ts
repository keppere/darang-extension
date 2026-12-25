import { NO_SOCKET_COMMAND } from '@ext/http/shared/socketRequest';
import type { HttpAuth, HttpBody, HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { isHeaderValue } from '@ext/http/shared/headers';
import type { ExportNote } from '@ext/http/shared/transfer/importResult';
import {
  appendQueryParams,
  checkUrlScheme,
  hasControlChar,
  hasEnabledContentType,
  HTTP_TOKEN,
  plainMediaType,
  validateAuth
} from '@ext/http/shared/transfer/writeCurl';
import { isContentTypeHeader } from './shared';
import type {
  CodeBasicAuth,
  CodeBody,
  CodeFormField,
  CodeHeader,
  CodeMultipartPart,
  CodeRequest
} from './types';

export type PreparedCode =
  { ok: true; request: CodeRequest; notes: ExportNote[] } | { ok: false; message: string };

interface PreparedAuth {
  basicAuth?: CodeBasicAuth;
  headers: CodeHeader[];
  extraQuery?: { name: string; value: string };
}

function prepareAuth(
  auth: HttpAuth | undefined,
  hasOwnAuthorization: boolean,
  notes: ExportNote[]
): PreparedAuth {
  const result: PreparedAuth = { headers: [] };
  if (!auth) return result;
  switch (auth.kind) {
    case 'basic':
      if (hasOwnAuthorization) return result;
      if (auth.username.includes(':')) {
        notes.push({ kind: 'basic-username-colon' });
      } else {
        result.basicAuth = { username: auth.username, password: auth.password };
      }
      return result;
    case 'bearer':
      if (!hasOwnAuthorization) {
        result.headers.push({ name: 'Authorization', value: `Bearer ${auth.token}` });
      }
      return result;
    case 'api-key':
      if (auth.placement === 'header') {
        const keyName = auth.name.trim();
        if (HTTP_TOKEN.test(keyName)) {
          result.headers.push({ name: keyName, value: auth.value });
        } else {
          notes.push({ kind: 'header-dropped', name: auth.name });
        }
      } else {
        result.extraQuery = { name: auth.name, value: auth.value };
      }
      return result;
    case 'oauth2':
      notes.push({ kind: 'oauth2-omitted' });
      return result;
    case 'digest':
    case 'jwt':
    case 'aws':
    case 'oauth1':
    case 'ntlm':
      notes.push({ kind: 'signed-sign-in-omitted' });
      return result;
    case 'unsupported':
      notes.push({ kind: 'unsupported-auth-omitted' });
      return result;
    case 'none':
    case 'inherit':
      return result;
    default:
      return auth satisfies never;
  }
}

function prepareBody(
  body: HttpBody | undefined,
  hasUserContentType: boolean,
  headers: CodeHeader[],
  notes: ExportNote[]
): CodeBody | undefined {
  if (!body) return undefined;
  switch (body.kind) {
    case 'json':
      if (!hasUserContentType) {
        headers.push({ name: 'Content-Type', value: 'application/json' });
      }
      return { kind: 'text', text: body.text };
    case 'text':
      if (!hasUserContentType && body.contentType) {
        if (isHeaderValue(body.contentType)) {
          headers.push({ name: 'Content-Type', value: body.contentType });
        } else {
          notes.push({ kind: 'content-type-dropped', name: 'body' });
        }
      }
      return { kind: 'text', text: body.text };
    case 'form': {
      const fields: CodeFormField[] = [];
      for (const field of body.fields) {
        if (field.enabled === false) continue;
        fields.push({ name: field.name, value: field.value });
      }
      return { kind: 'form', fields };
    }
    case 'multipart': {
      const parts: CodeMultipartPart[] = [];
      for (const part of body.parts) {
        if (part.kind === 'unsupported' || part.enabled === false) continue;
        const hasDeclaredType = part.contentType !== undefined && part.contentType.trim() !== '';
        const mediaType = plainMediaType(part.contentType);
        if (hasDeclaredType && !mediaType) {
          notes.push({ kind: 'content-type-dropped', name: part.name });
        }
        if (part.kind === 'text') {
          parts.push({
            kind: 'text',
            name: part.name,
            value: part.value,
            ...(mediaType ? { contentType: mediaType } : {})
          });
        } else {
          // Local file paths are never exported into generated code.
          parts.push({
            kind: 'file',
            name: part.name,
            ...(mediaType ? { contentType: mediaType } : {})
          });
        }
      }
      return { kind: 'multipart', parts };
    }
    case 'file':
      if (!hasUserContentType && body.contentType) {
        if (isHeaderValue(body.contentType)) {
          headers.push({ name: 'Content-Type', value: body.contentType });
        } else {
          notes.push({ kind: 'content-type-dropped', name: 'body' });
        }
      }
      return { kind: 'file' };
    case 'unsupported':
      notes.push({ kind: 'unsupported-body-omitted' });
      return undefined;
    default:
      return body satisfies never;
  }
}

/** Validates and converts an HTTP request template into a neutral shape shared by all generators. */
export function prepareCodeRequest(request: HttpRequestTemplate): PreparedCode {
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
  const isMultipart = request.body?.kind === 'multipart';
  const hasOwnAuthorization = request.headers.some(
    header =>
      header.enabled !== false &&
      HTTP_TOKEN.test(header.name.trim()) &&
      header.name.trim().toLowerCase() === 'authorization'
  );
  // Process sign-in before header validation so note order matches writeCurl.
  const auth = prepareAuth(request.auth, hasOwnAuthorization, notes);
  const userHeaders: CodeHeader[] = [];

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
    // Multipart libraries and Java's writer own the boundary, so a user Content-Type cannot match it.
    if (isMultipart && isContentTypeHeader(name)) continue;
    userHeaders.push({ name, value: header.value });
  }

  const headers: CodeHeader[] = [...auth.headers, ...userHeaders];
  const hasUserContentType = !isMultipart && hasEnabledContentType(request.headers);
  const body = prepareBody(request.body, hasUserContentType, headers, notes);
  const url = appendQueryParams(request.url, request.params, auth.extraQuery);
  const rawTimeout = request.settings?.timeoutMs;
  const timeoutMs =
    rawTimeout !== undefined && Number.isFinite(rawTimeout) && rawTimeout > 0
      ? rawTimeout
      : undefined;

  return {
    ok: true,
    request: {
      method,
      url,
      headers,
      ...(auth.basicAuth ? { basicAuth: auth.basicAuth } : {}),
      ...(body ? { body } : {}),
      hasUserContentType,
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      followRedirects: request.settings?.followRedirects !== false
    },
    notes
  };
}
