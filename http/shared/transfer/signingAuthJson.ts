import type { HttpAuth } from '@ext/http/shared/collection.types';
import {
  JWT_ALGORITHMS,
  OAUTH1_SIGNATURE_METHODS,
  usesSharedSecret,
  type SigningAuth
} from '@ext/http/shared/signing';

/** The names the format has for the sign-ins that sign. */
export const SIGNING_TYPES = {
  digest: 'digest',
  jwt: 'jwt',
  aws: 'awsv4',
  oauth1: 'oauth1',
  ntlm: 'ntlm'
} as const;

const DEFAULT_REGION = 'us-east-1';
const DEFAULT_SERVICE = 'execute-api';

/**
 * Reads the settings of a sign-in of the collection format. `undefined` for one that asks for something Darang does not do, such as a
 * signature in the URL: to sign in another way than the user wrote would only fail at the server.
 */
export function readSigningAuth(
  type: string,
  settings: ReadonlyMap<string, string>
): HttpAuth | undefined {
  const text = (key: string): string => settings.get(key) ?? '';
  switch (type) {
    case SIGNING_TYPES.digest:
      return { kind: 'digest', username: text('username'), password: text('password') };
    case SIGNING_TYPES.jwt: {
      const algorithm = JWT_ALGORITHMS.find(known => known === (text('algorithm') || 'HS256'));
      const isBearer = /^bearer\s*$/i.test(settings.get('headerPrefix') ?? 'Bearer');
      const isInHeader = (settings.get('addTokenTo') ?? 'header') === 'header';
      if (!algorithm || !isInHeader || !isBearer) return undefined;
      const lifetime = Number(text('lifetimeSeconds'));
      const isShared = usesSharedSecret(algorithm);
      return {
        kind: 'jwt',
        algorithm,
        key: text(isShared ? 'secret' : 'privateKey'),
        ...(isShared && text('isSecretBase64Encoded') === 'true' ? { isKeyBase64: true } : {}),
        claims: text('payload') || '{}',
        ...(/^\s*(?:\{\s*\}\s*)?$/.test(text('header')) ? {} : { header: text('header') }),
        ...(Number.isFinite(lifetime) && lifetime > 0 ? { lifetimeSeconds: lifetime } : {})
      };
    }
    case SIGNING_TYPES.aws:
      if (text('addAuthDataToQuery') === 'true') return undefined;
      return {
        kind: 'aws',
        accessKeyId: text('accessKey'),
        secretAccessKey: text('secretKey'),
        sessionToken: text('sessionToken'),
        region: text('region') || DEFAULT_REGION,
        service: text('service') || DEFAULT_SERVICE
      };
    case SIGNING_TYPES.oauth1: {
      const written = text('signatureMethod') || 'HMAC-SHA1';
      const signatureMethod = OAUTH1_SIGNATURE_METHODS.find(known => known === written);
      if (!signatureMethod || text('includeBodyHash') === 'true') return undefined;
      return {
        kind: 'oauth1',
        signatureMethod,
        placement: text('addParamsToHeader') === 'false' ? 'query' : 'header',
        consumerKey: text('consumerKey'),
        consumerSecret: text(signatureMethod === 'RSA-SHA1' ? 'privateKey' : 'consumerSecret'),
        token: text('token'),
        tokenSecret: text('tokenSecret'),
        ...(text('realm') ? { realm: text('realm') } : {})
      };
    }
    case SIGNING_TYPES.ntlm:
      return {
        kind: 'ntlm',
        username: text('username'),
        password: text('password'),
        domain: text('domain')
      };
    default:
      return undefined;
  }
}

export function writeSigningAuth(auth: SigningAuth): Record<string, unknown> {
  const type = SIGNING_TYPES[auth.kind];
  const entries = Object.entries(settingsOf(auth)).map(([key, value]) => ({
    key,
    value,
    type: typeof value === 'boolean' ? 'boolean' : 'string'
  }));
  return { type, [type]: entries };
}

function settingsOf(auth: SigningAuth): Record<string, string | boolean> {
  switch (auth.kind) {
    case 'digest':
      return { username: auth.username, password: auth.password };
    case 'jwt':
      return {
        algorithm: auth.algorithm,
        [usesSharedSecret(auth.algorithm) ? 'secret' : 'privateKey']: auth.key,
        isSecretBase64Encoded: auth.isKeyBase64 === true,
        payload: auth.claims,
        addTokenTo: 'header',
        headerPrefix: 'Bearer',
        ...(auth.header === undefined ? {} : { header: auth.header }),
        ...(auth.lifetimeSeconds === undefined
          ? {}
          : { lifetimeSeconds: String(auth.lifetimeSeconds) })
      };
    case 'aws':
      return {
        accessKey: auth.accessKeyId,
        secretKey: auth.secretAccessKey,
        sessionToken: auth.sessionToken,
        region: auth.region,
        service: auth.service
      };
    case 'oauth1':
      return {
        signatureMethod: auth.signatureMethod,
        consumerKey: auth.consumerKey,
        [auth.signatureMethod === 'RSA-SHA1' ? 'privateKey' : 'consumerSecret']:
          auth.consumerSecret,
        token: auth.token,
        tokenSecret: auth.tokenSecret,
        realm: auth.realm ?? '',
        addParamsToHeader: auth.placement === 'header'
      };
    case 'ntlm':
      return { username: auth.username, password: auth.password, domain: auth.domain };
    default:
      return auth satisfies never;
  }
}
