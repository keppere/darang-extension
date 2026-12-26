import type { HttpBody, HttpRequestTemplate } from './collection.types';
import { fillForm } from './fillForm';
import { fillMultipart } from './fillMultipart';
import { fillUrl } from './fillUrl';
import { fillHeaders, isHeaderValue, isToken, type OutgoingHeader } from './headers';
import { fillSignIn, SIGN_IN_PARAM, tokenSignInOf } from './signIn';
import { plainText, type MarkedText } from './markedText';
import type { BodyPiece } from './requestBody';
import { placeOfSignature, type PreparedSigning } from './signing';
import type { RequestProblem } from './send.types';
import { fillJson, fillText, type FillProblem, type Filled, type VariableScope } from './variables';

/** A request with its variables filled in, and nothing sent yet. */
export interface PreparedRequest {
  method: string;
  url: MarkedText;
  origin: string;
  headers: OutgoingHeader[];
  body?: BodyPiece[];
  /** Signs each hop. What it adds is not in `url` and `headers` yet. */
  signing?: PreparedSigning;
  /** It opens a WebSocket, and asks for these protocols. */
  socket?: { protocols: string[] };
}

export type Prepared =
  { ok: true; request: PreparedRequest } | { ok: false; problems: RequestProblem[] };

const METHOD = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,40}$/;

/** `CONNECT` asks a proxy for a tunnel, which is no request. */
export const canSendMethod = (method: string): boolean =>
  METHOD.test(method) && method.toUpperCase() !== 'CONNECT';

interface FilledBody {
  pieces: BodyPiece[];
  contentType: string;
}

function fillBody(body: HttpBody, scope: VariableScope): Filled<FilledBody> {
  const asText = (content: Filled<MarkedText>, contentType: string): Filled<FilledBody> =>
    content.ok
      ? {
          ok: true,
          value: { pieces: [{ kind: 'text', content: content.value }], contentType }
        }
      : content;
  const typed = (contentType: string | undefined, fallback: string): string | undefined => {
    const type = contentType?.trim() || fallback;
    return isHeaderValue(type) ? type : undefined;
  };
  const badType: Filled<FilledBody> = { ok: false, problems: [{ kind: 'invalid-header-value' }] };
  switch (body.kind) {
    case 'json':
      return asText(fillJson(body.text, scope), 'application/json');
    case 'text': {
      const contentType = typed(body.contentType, 'text/plain; charset=utf-8');
      return contentType ? asText(fillText(body.text, scope), contentType) : badType;
    }
    case 'form':
      return asText(fillForm(body.fields, scope), 'application/x-www-form-urlencoded');
    case 'multipart': {
      const boundary = `----darang-${crypto.randomUUID()}`;
      const pieces = fillMultipart(body.parts, boundary, scope);
      if (!pieces.ok) return pieces;
      const contentType = `multipart/form-data; boundary=${boundary}`;
      return { ok: true, value: { pieces: pieces.value, contentType } };
    }
    case 'file': {
      const contentType = typed(body.contentType, 'application/octet-stream');
      if (!contentType) return badType;
      return { ok: true, value: { pieces: [{ kind: 'file', path: body.path }], contentType } };
    }
    case 'unsupported':
      return { ok: false, problems: [{ kind: 'unsupported-body' }] };
    default:
      return body satisfies never;
  }
}

/**
 * Fills in a request. All its problems are reported at once, each with the place it is in. A request that signs in with
 * OAuth 2.0 needs the `accessToken`.
 */
export function prepareRequest(
  request: HttpRequestTemplate,
  scope: VariableScope,
  accessToken?: MarkedText
): Prepared {
  const problems: RequestProblem[] = [];
  const valueOf = <T>(filled: Filled<T>, place: RequestProblem['place']): T | undefined => {
    if (filled.ok) return filled.value;
    problems.push(
      ...filled.problems.map((problem: FillProblem): RequestProblem => ({
        ...problem,
        place: problem.fieldId === SIGN_IN_PARAM ? 'sign-in' : place
      }))
    );
    return undefined;
  };

  const { socket } = request;
  // As it goes out: Node sends every method in capitals.
  const method = socket ? 'GET' : request.method.trim().toUpperCase();
  const template = socket ? undefined : request.body;
  // CONNECT would turn the connection into a tunnel.
  if (!canSendMethod(method)) {
    problems.push({ kind: 'invalid-method', place: 'method' });
  }
  // One that an own header replaces needs no token.
  const auth = request.auth?.kind === 'oauth2' ? tokenSignInOf(request) : request.auth;
  const signIn = valueOf(fillSignIn(auth, scope, accessToken), 'sign-in');
  const params = [...request.params, ...(signIn?.params ?? [])];
  const url = valueOf(
    fillUrl(request.url, params, scope, { isSocket: socket !== undefined }),
    'url'
  );
  const headers = valueOf(fillHeaders(request.headers, scope), 'header');
  const body = template && valueOf(fillBody(template, scope), 'body');
  const protocols = (socket?.protocols ?? []).map(protocol => protocol.trim()).filter(Boolean);
  if (!protocols.every(isToken)) {
    problems.push({ kind: 'invalid-protocol', place: 'settings' });
  }
  if (problems.length > 0 || !url || !headers) return { ok: false, problems };

  const isContentType = ({ name }: OutgoingHeader): boolean =>
    name.toLowerCase() === 'content-type';
  // One the user typed cannot name the boundary between the parts, and no server could read the body.
  const sent = template?.kind === 'multipart' ? headers.filter(h => !isContentType(h)) : headers;
  if (body && !sent.some(isContentType)) {
    sent.push({ name: 'Content-Type', value: plainText(body.contentType) });
  }
  // A header the user wrote is the one they mean.
  const hasOwn = (name: string): boolean =>
    sent.some(header => header.name.toLowerCase() === name.toLowerCase());
  sent.push(...(signIn?.headers ?? []).filter(({ name }) => !hasOwn(name)));
  const { signing } = signIn ?? {};
  const isReplaced =
    signing && placeOfSignature(signing.signer) === 'header' && hasOwn('Authorization');
  return {
    ok: true,
    request: {
      method,
      url: url.url,
      origin: url.origin,
      headers: sent,
      body: body?.pieces,
      signing: isReplaced ? undefined : signing,
      socket: socket && { protocols }
    }
  };
}
