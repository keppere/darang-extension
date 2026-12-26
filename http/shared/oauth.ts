import { isRecord } from '@shared/utils/guards';
import type { HttpOAuth2 } from './collection.types';
import { fillUrl, type FilledUrl } from './fillUrl';
import { basicCredentials, isHeaderValue } from './headers';
import { encodeMarked, joinMarked, plainText, type MarkedText } from './markedText';
import { encodeFormValue } from './percentEncoding';
import type { PreparedRequest } from './prepareRequest';
import {
  fillText,
  type FillProblem,
  type Filled,
  type SignInField,
  type VariableScope
} from './variables';

/** A sign-in with its variables filled in. */
export interface FilledOAuth {
  auth: HttpOAuth2;
  token: FilledUrl;
  clientId: MarkedText;
  clientSecret: MarkedText;
  scope: MarkedText;
  /** The same for every request that can share a token, and different when any address or client differs. */
  identity: string;
}

const NEEDED: Record<HttpOAuth2['grant'], [keyof HttpOAuth2, SignInField][]> = {
  'authorization-code': [
    ['authorizationUrl', 'sign-in-address'],
    ['tokenUrl', 'token-address'],
    ['clientId', 'client-id']
  ],
  'client-credentials': [
    ['tokenUrl', 'token-address'],
    ['clientId', 'client-id']
  ]
};

export function fillOAuth(auth: HttpOAuth2, variables: VariableScope): Filled<FilledOAuth> {
  const missing = NEEDED[auth.grant]
    .filter(([field]) => !auth[field]?.trim())
    .map(([, name]): FillProblem => ({ kind: 'sign-in-incomplete', missing: name }));
  if (missing.length > 0) return { ok: false, problems: missing };
  const token = fillUrl(auth.tokenUrl, [], variables);
  const authorizationUrl = fillText(
    auth.grant === 'authorization-code' ? auth.authorizationUrl.trim() : '',
    variables
  );
  const clientId = fillText(auth.clientId.trim(), variables);
  const clientSecret = fillText(auth.clientSecret, variables);
  const scope = fillText(auth.scope.trim(), variables);
  if (!token.ok || !authorizationUrl.ok || !clientId.ok || !clientSecret.ok || !scope.ok) {
    const all = [authorizationUrl, token, clientId, clientSecret, scope];
    return { ok: false, problems: all.flatMap(filled => (filled.ok ? [] : filled.problems)) };
  }
  if (clientId.value.text.trim() === '') {
    return { ok: false, problems: [{ kind: 'sign-in-incomplete', missing: 'client-id' }] };
  }
  return {
    ok: true,
    value: {
      auth,
      token: token.value,
      clientId: clientId.value,
      clientSecret: clientSecret.value,
      scope: scope.value,
      identity: JSON.stringify([
        auth.grant,
        authorizationUrl.value.text,
        token.value.url.text,
        clientId.value.text,
        scope.value.text
      ])
    }
  };
}

export interface BrowserSignIn {
  state: string;
  /** Of the verifier that goes with the code later. */
  codeChallenge: string;
  redirectUrl: string;
}

/** Parameters that stand for all the others. */
const WHOLE_REQUEST: ReadonlySet<string> = new Set(['request', 'request_uri']);

/** The page the user signs in at. */
export function authorizationUrl(
  auth: HttpOAuth2,
  variables: VariableScope,
  { state, codeChallenge, redirectUrl }: BrowserSignIn
): Filled<FilledUrl> {
  const params: [string, string][] = [
    ['response_type', 'code'],
    ['client_id', auth.clientId.trim()],
    ['redirect_uri', redirectUrl],
    ['scope', auth.scope.trim()],
    ['state', state],
    ['code_challenge', codeChallenge],
    ['code_challenge_method', 'S256']
  ];
  const fields = params
    .filter(([, value]) => value !== '')
    .map(([name, value]) => ({ id: name, name, value }));
  const page = fillUrl(auth.authorizationUrl, fields, variables);
  if (!page.ok) return page;
  // The provider may read the first of two: one the address brings along could send the code to someone else.
  const names = [...new URL(page.value.url.text).searchParams.keys()].map(name =>
    name.toLowerCase()
  );
  const isOurs = new Set(params.map(([name]) => name));
  const taken = names.find(
    (name, index) => WHOLE_REQUEST.has(name) || (isOurs.has(name) && names.indexOf(name) !== index)
  );
  return taken === undefined
    ? page
    : { ok: false, problems: [{ kind: 'sign-in-field-in-address', name: taken }] };
}

/** A request for a token. `fields` say what it is asked for with. */
export function tokenRequest(
  { auth, token, clientId, clientSecret }: FilledOAuth,
  fields: readonly (readonly [string, MarkedText])[]
): PreparedRequest {
  const encoded = (text: MarkedText): MarkedText => encodeMarked(text, encodeFormValue);
  const usesHeader = clientSecret.text !== '' && auth.clientAuthentication !== 'body';
  const client: [string, MarkedText][] = usesHeader
    ? []
    : [
        ['client_id', clientId],
        ['client_secret', clientSecret]
      ];
  const body = [...fields, ...client]
    .filter(([, value]) => value.text !== '')
    .flatMap(([name, value], index) => [
      plainText(`${index === 0 ? '' : '&'}${name}=`),
      encoded(value)
    ]);
  return {
    method: 'POST',
    url: token.url,
    origin: token.origin,
    headers: [
      { name: 'Accept', value: plainText('application/json') },
      { name: 'Content-Type', value: plainText('application/x-www-form-urlencoded') },
      ...(usesHeader
        ? [
            {
              name: 'Authorization',
              value: basicCredentials(encoded(clientId), encoded(clientSecret))
            }
          ]
        : [])
    ],
    body: [{ kind: 'text', content: joinMarked(body) }]
  };
}

export interface OAuthToken {
  accessToken: string;
  /** In milliseconds. Unknown when the server did not say. */
  expiresAt?: number;
  refreshToken?: string;
}

export type TokenReply =
  | { ok: true; token: OAuthToken }
  /** `error` is the code the standard gives the reason; `message` can quote the server. */
  | { ok: false; error?: string; message: string };

const MAX_REASON_LENGTH = 300;

/** Reads a token server's answer. An error can come with status 200 too. */
export function parseTokenReply(status: number, text: string, now: number): TokenReply {
  let reply: unknown;
  try {
    reply = JSON.parse(text);
  } catch {
    reply = undefined;
  }
  if (!isRecord(reply)) {
    return { ok: false, message: `The token server answered ${status}, without a token.` };
  }
  const { access_token: accessToken, token_type: tokenType, error, error_description } = reply;
  if (typeof error === 'string' && error !== '') {
    const description = typeof error_description === 'string' ? error_description.trim() : '';
    const reason = description || error;
    return {
      ok: false,
      error,
      message: `The token server refused: ${reason.slice(0, MAX_REASON_LENGTH)}`
    };
  }
  if (status >= 300 || typeof accessToken !== 'string' || accessToken === '') {
    return { ok: false, message: `The token server answered ${status}, without a token.` };
  }
  if (!isHeaderValue(accessToken) || /\s/.test(accessToken)) {
    return { ok: false, message: 'The token server sent a token that no header can hold.' };
  }
  // The standard demands a type, and many servers leave it out.
  if (typeof tokenType === 'string' && tokenType.toLowerCase() !== 'bearer') {
    return { ok: false, message: 'The token server gave a kind of token Darang cannot use.' };
  }
  const { expires_in: expiresIn, refresh_token: refreshToken } = reply;
  // Some servers send the number as text.
  const seconds = typeof expiresIn === 'boolean' ? 0 : Number(expiresIn ?? 0);
  const expiresAt = now + seconds * 1000;
  return {
    ok: true,
    token: {
      accessToken,
      expiresAt: seconds > 0 && Number.isFinite(expiresAt) ? expiresAt : undefined,
      refreshToken:
        typeof refreshToken === 'string' && refreshToken !== '' ? refreshToken : undefined
    }
  };
}

/** A token this close to its end can end on the way. */
const EXPIRY_MARGIN_MS = 30_000;

export const isExpired = ({ expiresAt }: OAuthToken, now: number): boolean =>
  expiresAt !== undefined && expiresAt - EXPIRY_MARGIN_MS <= now;
