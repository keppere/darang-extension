import type { HttpAuth, HttpCollection, HttpRequestTemplate } from './collection.types';
import { holdsLiteralCredential } from './headers';
import { hasLiteralText } from './variables';

/** A credential written into a collection instead of a variable reference. */
export interface LiteralSecret {
  /** The folder or request it is in; `undefined` for the collection's own sign-in. */
  itemId?: string;
  field: 'password' | 'token' | 'api-key' | 'client-secret' | 'signing-key' | 'header' | 'url';
  /** The header's id, for `header`. */
  fieldId?: string;
}

function inAuth(auth: HttpAuth | undefined): LiteralSecret['field'] | undefined {
  if (!auth) return undefined;
  switch (auth.kind) {
    case 'basic':
    case 'digest':
    case 'ntlm':
      return hasLiteralText(auth.password) ? 'password' : undefined;
    case 'bearer':
      return hasLiteralText(auth.token) ? 'token' : undefined;
    case 'api-key':
      return hasLiteralText(auth.value) ? 'api-key' : undefined;
    case 'oauth2':
      return hasLiteralText(auth.clientSecret) ? 'client-secret' : undefined;
    case 'jwt':
      return hasLiteralText(auth.key) ? 'signing-key' : undefined;
    case 'aws':
      return hasLiteralText(auth.secretAccessKey) || hasLiteralText(auth.sessionToken)
        ? 'signing-key'
        : undefined;
    case 'oauth1':
      return hasLiteralText(auth.consumerSecret) || hasLiteralText(auth.tokenSecret)
        ? 'signing-key'
        : undefined;
    case 'none':
    case 'inherit':
    case 'unsupported':
      return undefined;
    default:
      return auth satisfies never;
  }
}

/**
 * `https://user:password@host`, which cannot be sent and should not be saved. As in a URL parser, the password starts
 * at the first colon and ends at the last `@`.
 */
export const URL_PASSWORD = /^[^/?#\\]*:\/\/[^/?#\\:]*:([^/?#\\]*)@/;

function inRequest(request: HttpRequestTemplate): Omit<LiteralSecret, 'itemId'>[] {
  const found: Omit<LiteralSecret, 'itemId'>[] = request.headers
    .filter(holdsLiteralCredential)
    .map(({ id }) => ({ field: 'header', fieldId: id }));
  const password = URL_PASSWORD.exec(request.url.trim())?.[1];
  if (password !== undefined && hasLiteralText(password)) found.push({ field: 'url' });
  return found;
}

/** Every credential a collection holds as plain text, which would be synced and exported with it. */
export function findLiteralSecrets(collection: HttpCollection): LiteralSecret[] {
  const found: LiteralSecret[] = [];
  const own = inAuth(collection.auth);
  if (own) found.push({ field: own });
  for (const item of collection.items) {
    if (item.kind === 'unsupported') continue;
    const field = inAuth(item.kind === 'folder' ? item.auth : item.request.auth);
    if (field) found.push({ itemId: item.id, field });
    if (item.kind === 'request') {
      found.push(...inRequest(item.request).map(secret => ({ itemId: item.id, ...secret })));
    }
  }
  return found;
}
