import type { HttpAuth } from '@ext/http/shared/collection.types';
import {
  credentialOf,
  SIGN_IN_CREDENTIALS,
  withCredential
} from '@ext/http/shared/credentialFields';

export const SIGN_IN_LABELS: Record<HttpAuth['kind'], string> = {
  inherit: 'Inherit',
  none: 'None',
  basic: 'User name and password',
  bearer: 'Bearer token',
  'api-key': 'API key',
  oauth2: 'OAuth 2.0',
  digest: 'Digest',
  jwt: 'JWT, signed here',
  aws: 'AWS Signature',
  oauth1: 'OAuth 1.0',
  ntlm: 'NTLM (Windows)',
  unsupported: 'Unknown to this version'
};

export type EditableSignIn = Exclude<HttpAuth['kind'], 'unsupported'>;

export const SIGN_IN_KINDS: readonly EditableSignIn[] = [
  'none',
  'basic',
  'bearer',
  'api-key',
  'oauth2',
  'digest',
  'jwt',
  'aws',
  'oauth1',
  'ntlm'
];

function emptySignIn(kind: EditableSignIn): HttpAuth {
  switch (kind) {
    case 'none':
    case 'inherit':
      return { kind };
    case 'basic':
    case 'digest':
      return { kind, username: '', password: '' };
    case 'ntlm':
      return { kind, username: '', password: '', domain: '' };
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
    case 'jwt':
      return { kind, algorithm: 'HS256', key: '', claims: '{}', lifetimeSeconds: 300 };
    case 'aws':
      return {
        kind,
        accessKeyId: '',
        secretAccessKey: '',
        sessionToken: '',
        region: '',
        service: ''
      };
    case 'oauth1':
      return {
        kind,
        signatureMethod: 'HMAC-SHA1',
        placement: 'header',
        consumerKey: '',
        consumerSecret: '',
        token: '',
        tokenSecret: ''
      };
    default:
      return kind satisfies never;
  }
}

/** Another way to sign in, with the credentials of the one before. */
export const changeSignInKind = (auth: HttpAuth, kind: EditableSignIn): HttpAuth =>
  SIGN_IN_CREDENTIALS.reduce(
    (next, field) => withCredential(next, credentialOf(auth, field) ?? '', field),
    emptySignIn(kind)
  );
