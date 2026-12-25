import type { HttpBody, HttpRequestTemplate } from './collection.types';
import { fillForm } from './fillForm';
import { fillUrl } from './fillUrl';
import { fillHeaders, isHeaderValue, type OutgoingHeader } from './headers';
import { plainText, type MarkedText } from './markedText';
import type { RequestProblem } from './send.types';
import { fillText, type FillProblem, type Filled, type VariableScope } from './variables';

/** A request with its variables filled in, and nothing sent yet. */
export interface PreparedRequest {
  method: string;
  url: MarkedText;
  origin: string;
  headers: OutgoingHeader[];
  body?: MarkedText;
}

export type Prepared =
  { ok: true; request: PreparedRequest } | { ok: false; problems: RequestProblem[] };

const METHOD = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,40}$/;

interface FilledBody {
  content: MarkedText;
  contentType: string;
}

function fillBody(body: HttpBody, scope: VariableScope): Filled<FilledBody> {
  const withType = (content: Filled<MarkedText>, contentType: string): Filled<FilledBody> =>
    content.ok ? { ok: true, value: { content: content.value, contentType } } : content;
  switch (body.kind) {
    case 'json':
      return withType(fillText(body.text, scope), 'application/json');
    case 'text': {
      const contentType = body.contentType?.trim() || 'text/plain; charset=utf-8';
      if (!isHeaderValue(contentType)) {
        return { ok: false, problems: [{ kind: 'invalid-header-value' }] };
      }
      return withType(fillText(body.text, scope), contentType);
    }
    case 'form':
      return withType(fillForm(body.fields, scope), 'application/x-www-form-urlencoded');
    case 'multipart':
    case 'file':
    case 'unsupported':
      return { ok: false, problems: [{ kind: 'unsupported-body' }] };
    default:
      return body satisfies never;
  }
}

/** Fills in a request. All its problems are reported at once, each with the place it is in. */
export function prepareRequest(request: HttpRequestTemplate, scope: VariableScope): Prepared {
  const problems: RequestProblem[] = [];
  const valueOf = <T>(filled: Filled<T>, place: RequestProblem['place']): T | undefined => {
    if (filled.ok) return filled.value;
    problems.push(...filled.problems.map((problem: FillProblem) => ({ ...problem, place })));
    return undefined;
  };

  const method = request.method.trim();
  // CONNECT would turn the connection into a tunnel.
  if (!METHOD.test(method) || method.toUpperCase() === 'CONNECT') {
    problems.push({ kind: 'invalid-method', place: 'method' });
  }
  const url = valueOf(fillUrl(request.url, request.params, scope), 'url');
  const headers = valueOf(fillHeaders(request.headers, scope), 'header');
  const body = request.body && valueOf(fillBody(request.body, scope), 'body');
  if (problems.length > 0 || !url || !headers) return { ok: false, problems };

  const hasContentType = headers.some(({ name }) => name.toLowerCase() === 'content-type');
  if (body && !hasContentType) {
    headers.push({ name: 'Content-Type', value: plainText(body.contentType) });
  }
  return {
    ok: true,
    request: { method, url: url.url, origin: url.origin, headers, body: body?.content }
  };
}
