import type {
  HttpAuth,
  HttpCollection,
  HttpField,
  HttpOAuth2,
  HttpRequestTemplate
} from './collection.types';
import { ancestorIds } from './collectionEdits';
import { basicCredentials, bearerCredentials, fillHeader, type OutgoingHeader } from './headers';
import type { MarkedText } from './markedText';
import { fillSigning, placeOfSignature, type PreparedSigning } from './signing';
import { fillText, type FillProblem, type Filled, type VariableScope } from './variables';

export const inheritsSignIn = (auth: HttpAuth | undefined): boolean =>
  !auth || auth.kind === 'inherit';

/**
 * The sign-in an item of a collection uses: its own, or the nearest one above it. `undefined` leaves it to the
 * environment.
 */
export function signInOf(collection: HttpCollection, itemId: string): HttpAuth | undefined {
  const byId = new Map(collection.items.map(item => [item.id, item]));
  const visited = new Set<string>();
  let item = byId.get(itemId);
  while (item && !visited.has(item.id)) {
    visited.add(item.id);
    const auth =
      item.kind === 'request' ? item.request.auth : item.kind === 'folder' ? item.auth : undefined;
    if (!inheritsSignIn(auth)) return auth;
    item = item.parentId === undefined ? undefined : byId.get(item.parentId);
  }
  return inheritsSignIn(collection.auth) ? undefined : collection.auth;
}

/** Who says the sign-in of an item that has none itself. */
export type SignInSource =
  | { kind: 'folder'; name: string; auth?: HttpAuth }
  | { kind: 'collection'; auth?: HttpAuth }
  | { kind: 'environment' };

export function signInAbove(collection: HttpCollection, itemId: string): SignInSource {
  for (const id of ancestorIds(collection, itemId)) {
    const item = collection.items.find(candidate => candidate.id === id);
    if (item?.kind === 'folder' && !inheritsSignIn(item.auth)) {
      return { kind: 'folder', name: item.name, auth: item.auth };
    }
  }
  return inheritsSignIn(collection.auth)
    ? { kind: 'environment' }
    : { kind: 'collection', auth: collection.auth };
}

/** The id of the parameter a sign-in adds to the URL. */
export const SIGN_IN_PARAM = 'sign-in';

/** What a sign-in adds to a request. */
export interface FilledSignIn {
  headers: OutgoingHeader[];
  /** Templates, filled in with the URL's own. */
  params: HttpField[];
  /** For the engine to compute the credential with. */
  signing?: PreparedSigning;
}

const failed = (problem: FillProblem): Filled<FilledSignIn> => ({
  ok: false,
  problems: [problem]
});

const authorization = (value: MarkedText): Filled<FilledSignIn> => ({
  ok: true,
  value: { headers: [{ name: 'Authorization', value }], params: [] }
});

export function fillSignIn(
  auth: HttpAuth | undefined,
  scope: VariableScope,
  accessToken?: MarkedText
): Filled<FilledSignIn> {
  if (!auth) return { ok: true, value: { headers: [], params: [] } };
  switch (auth.kind) {
    case 'none':
    case 'inherit':
      return { ok: true, value: { headers: [], params: [] } };
    case 'basic': {
      const username = fillText(auth.username, scope);
      const password = fillText(auth.password, scope);
      if (username.ok && password.ok) {
        return authorization(basicCredentials(username.value, password.value));
      }
      return {
        ok: false,
        problems: [username, password].flatMap(filled => (filled.ok ? [] : filled.problems))
      };
    }
    case 'bearer':
      if (auth.token.trim() === '') return failed({ kind: 'sign-in-incomplete', missing: 'token' });
      return withHeader({ name: 'Authorization', value: `Bearer ${auth.token.trim()}` }, scope);
    case 'api-key': {
      const { name, value, placement } = auth;
      if (name.trim() === '') return failed({ kind: 'sign-in-incomplete', missing: 'key-name' });
      if (value.trim() === '') return failed({ kind: 'sign-in-incomplete', missing: 'key-value' });
      if (placement === 'header') return withHeader({ name, value }, scope);
      return { ok: true, value: { headers: [], params: [{ id: SIGN_IN_PARAM, name, value }] } };
    }
    case 'oauth2':
      return accessToken
        ? authorization(bearerCredentials(accessToken))
        : failed({ kind: 'not-signed-in' });
    case 'digest':
    case 'jwt':
    case 'aws':
    case 'oauth1':
    case 'ntlm': {
      const signing = fillSigning(auth, scope);
      return signing.ok
        ? { ok: true, value: { headers: [], params: [], signing: signing.value } }
        : signing;
    }
    case 'unsupported':
      return failed({ kind: 'unsupported-sign-in' });
    default:
      return auth satisfies never;
  }
}

function withHeader(
  header: Pick<HttpField, 'name' | 'value'>,
  scope: VariableScope
): Filled<FilledSignIn> {
  const filled = fillHeader(header, scope);
  return filled.ok
    ? { ok: true, value: { headers: [{ ...filled.value, isCredential: true }], params: [] } }
    : filled;
}

/** The header a sign-in is sent in. `undefined` for one that goes into the URL, or is none. */
function headerOfSignIn(auth: HttpAuth): string | undefined {
  switch (auth.kind) {
    case 'none':
    case 'inherit':
    case 'unsupported':
      return undefined;
    case 'api-key':
      return auth.placement === 'header' ? auth.name : undefined;
    case 'basic':
    case 'bearer':
    case 'oauth2':
      return 'Authorization';
    case 'digest':
    case 'jwt':
    case 'aws':
    case 'oauth1':
    case 'ntlm':
      return placeOfSignature(auth) === 'header' ? 'Authorization' : undefined;
    default:
      return auth satisfies never;
  }
}

/**
 * The sign-in a request is sent with. A header of its own that is on replaces the one of the sign-in: it is the one the user means.
 * `prepareRequest` does the same with the names filled in.
 */
export function usedSignIn({
  auth,
  headers
}: Pick<HttpRequestTemplate, 'auth' | 'headers'>): HttpAuth | undefined {
  const written = auth && headerOfSignIn(auth)?.trim().toLowerCase();
  // A name that is still empty is that of no header, and a new row has one too.
  const isReplaced =
    !!written &&
    headers.some(({ name, enabled }) => enabled !== false && name.trim().toLowerCase() === written);
  return isReplaced ? undefined : auth;
}

/** The OAuth 2.0 sign-in a request needs a token of. */
export function tokenSignInOf(request: HttpRequestTemplate): HttpOAuth2 | undefined {
  const auth = usedSignIn(request);
  return auth?.kind === 'oauth2' ? auth : undefined;
}
