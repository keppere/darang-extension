import { NO_SOCKET_COMMAND } from '@ext/http/shared/socketRequest';
import type { HttpBody, HttpField, HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { fillProblemText } from '@ext/http/shared/fillProblemText';
import { secretNamesIn } from '@ext/http/shared/markedText';
import { secretsToApprove } from '@ext/http/shared/origins';
import { prepareRequest } from '@ext/http/shared/prepareRequest';
import { textsOf } from '@ext/http/shared/requestBody';
import type { HttpSendRequest } from '@ext/http/shared/send.types';
import { fillText, type VariableScope } from '@ext/http/shared/variables';
import { exportNoteText, type CurlExportResult, type ExportNote } from './importResult';
import { writeCurl } from './writeCurl';

export type CopyCurlRequest = Omit<HttpSendRequest, 'sendId'>;

/** Whether it was copied. The command is not in it: it holds the secrets. */
export type CopiedCurl = { ok: true; notes: string[] } | { ok: false; message: string };

const isContentType = ({ name }: { name: string }): boolean =>
  name.trim().toLowerCase() === 'content-type';

/** The parts filled in one by one, since the command has a place for each, or the first thing that is wrong. */
function filledParts(
  body: HttpBody & { kind: 'multipart' },
  scope: VariableScope
): { ok: true; body: HttpBody } | { ok: false; message: string } {
  const parts: typeof body.parts = [];
  for (const part of body.parts) {
    if (part.kind === 'unsupported') {
      // The command is written without it, and says so.
      parts.push(part);
      continue;
    }
    if (part.enabled === false) continue;
    const name = fillText(part.name, scope);
    const value = fillText(part.kind === 'text' ? part.value : '', scope);
    if (!name.ok) return { ok: false, message: fillProblemText(name.problems[0]) };
    if (!value.ok) return { ok: false, message: fillProblemText(value.problems[0]) };
    parts.push(
      part.kind === 'text'
        ? { ...part, name: name.value.text, value: value.value.text }
        : { ...part, name: name.value.text }
    );
  }
  return { ok: true, body: { ...body, parts } };
}

/** The cURL command that sends what Darang would send, secrets in plain text. */
export function writeCurlWithValues(
  template: HttpRequestTemplate,
  scope: VariableScope,
  allowedOrigins: ReadonlySet<string> = new Set()
): CurlExportResult {
  if (template.socket) return { ok: false, message: NO_SOCKET_COMMAND };
  const notes: ExportNote[] = [];
  let request = template;
  const auth = template.auth?.kind;
  if (auth === 'oauth2' || auth === 'unsupported') {
    notes.push({ kind: auth === 'oauth2' ? 'oauth2-omitted' : 'unsupported-auth-omitted' });
    request = { ...request, auth: { kind: 'none' } };
  }

  const { body } = template;
  let written: HttpBody | undefined;
  switch (body?.kind) {
    case 'multipart': {
      const filled = filledParts(body, scope);
      if (!filled.ok) return filled;
      written = filled.body;
      request = { ...request, body: undefined };
      break;
    }
    case 'file':
    case 'unsupported':
      written = body;
      request = { ...request, body: undefined };
      break;
    case 'json':
    case 'text':
    case 'form':
    case undefined:
      break;
    default:
      body satisfies never;
  }

  const prepared = prepareRequest(request, scope);
  if (!prepared.ok) return { ok: false, message: fillProblemText(prepared.problems[0]) };
  const { method, url, origin, headers, body: pieces } = prepared.request;
  const names = secretsToApprove(
    origin,
    secretNamesIn(url, ...headers.map(({ value }) => value), ...textsOf(pieces ?? [])),
    { allowedOrigins }
  );
  if (names.length > 0) notes.push({ kind: 'secrets-to-other-origin', origin, names });
  if (pieces) {
    const text = textsOf(pieces)
      .map(content => content.text)
      .join('');
    written = { kind: 'text', text };
  }
  const result = writeCurl({
    method,
    url: url.text,
    params: [],
    headers: headers
      // Only cURL knows the boundary it puts between the parts.
      .filter(header => body?.kind !== 'multipart' || !isContentType(header))
      .map(({ name, value }, index): HttpField => ({ id: String(index), name, value: value.text })),
    body: written,
    settings: template.settings
  });
  return result.ok ? { ...result, notes: [...notes, ...result.notes] } : result;
}

/** What to tell about a command that was written. */
export const curlNotes = (notes: readonly ExportNote[]): string[] => notes.map(exportNoteText);
