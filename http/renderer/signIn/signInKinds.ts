import type { HttpAuth } from '@ext/http/shared/collection.types';
import { credentialOf, withCredential } from '@ext/http/shared/credentialFields';

export const SIGN_IN_LABELS: Record<HttpAuth['kind'], string> = {
  inherit: 'Inherit',
  none: 'None',
  basic: 'User name and password',
  bearer: 'Bearer token',
  'api-key': 'API key',
  oauth2: 'OAuth 2.0',
  unsupported: 'Unknown to this version'
};

export type EditableSignIn = Exclude<HttpAuth['kind'], 'unsupported'>;

export const SIGN_IN_KINDS: readonly EditableSignIn[] = [
  'none',
  'basic',
  'bearer',
  'api-key',
  'oauth2'
];

function emptySignIn(kind: EditableSignIn): HttpAuth {
  switch (kind) {
    case 'none':
    case 'inherit':
      return { kind };
    case 'basic':
      return { kind, username: '', password: '' };
    case 'bearer':
      return { kind, token: '' };
    case 'api-key':
      return { kind, placement: 'header', name: 'X-Api-Key', value: '' };
    case 'oauth2':
      return {
        kind,
        grant: 'authorization-code',
        authorizationUrl: '',
        tokenUrl: '',
        clientId: '',
        clientSecret: '',
        scope: ''
      };
    default:
      return kind satisfies never;
  }
}

/** Another way to sign in, with the credential of the one before. */
export const changeSignInKind = (auth: HttpAuth, kind: EditableSignIn): HttpAuth =>
  withCredential(emptySignIn(kind), credentialOf(auth) ?? '');
