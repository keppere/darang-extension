import { constants, createHmac, sign, type KeyObject } from 'node:crypto';
import { isRecord } from '@shared/utils/guards';
import { parsePemPrivateKey, type SigningFailure } from './common';

export const JWT_ALGORITHMS = [
  'HS256',
  'HS384',
  'HS512',
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'PS384',
  'PS512',
  'ES256',
  'ES384',
  'ES512',
  'EdDSA'
] as const;

export type JwtAlgorithm = (typeof JWT_ALGORITHMS)[number];

export type JwtKey =
  { kind: 'secret'; secret: string; encoding?: 'utf8' | 'base64' } | { kind: 'pem'; pem: string };

export interface SignJwtInput {
  /** Algorithm name; validated at runtime so `"none"` and unsupported values are refused cleanly. */
  algorithm: string;
  key: JwtKey;
  /** Optional JSON object text for the JWS protected header. */
  header?: string;
  /** JSON object text for the JWT claims set. */
  claims: string;
  /** Current time in milliseconds since the Unix epoch (e.g. `Date.now()`). */
  now: number;
  /** When set, adds `exp` if not already present in `claims`. */
  expiresInSeconds?: number;
  /** When true, adds `iat` if not already present in `claims`. */
  includeIat?: boolean;
}

export type JwtSignResult = { ok: true; token: string } | SigningFailure;

type AlgorithmSpec =
  | { family: 'hmac'; digest: 'sha256' | 'sha384' | 'sha512' }
  | { family: 'rsa'; digest: 'sha256' | 'sha384' | 'sha512' }
  | { family: 'pss'; digest: 'sha256' | 'sha384' | 'sha512' }
  | {
      family: 'ec';
      digest: 'sha256' | 'sha384' | 'sha512';
      curve: 'prime256v1' | 'secp384r1' | 'secp521r1';
      curveLabel: 'P-256' | 'P-384' | 'P-521';
    }
  | { family: 'eddsa' };

const ALGORITHM_SPECS: Record<JwtAlgorithm, AlgorithmSpec> = {
  HS256: { family: 'hmac', digest: 'sha256' },
  HS384: { family: 'hmac', digest: 'sha384' },
  HS512: { family: 'hmac', digest: 'sha512' },
  RS256: { family: 'rsa', digest: 'sha256' },
  RS384: { family: 'rsa', digest: 'sha384' },
  RS512: { family: 'rsa', digest: 'sha512' },
  PS256: { family: 'pss', digest: 'sha256' },
  PS384: { family: 'pss', digest: 'sha384' },
  PS512: { family: 'pss', digest: 'sha512' },
  ES256: { family: 'ec', digest: 'sha256', curve: 'prime256v1', curveLabel: 'P-256' },
  ES384: { family: 'ec', digest: 'sha384', curve: 'secp384r1', curveLabel: 'P-384' },
  ES512: { family: 'ec', digest: 'sha512', curve: 'secp521r1', curveLabel: 'P-521' },
  EdDSA: { family: 'eddsa' }
};

const MIN_RSA_BITS = 2048;
/** Either alphabet: secrets for tokens are handed out in both. */
const STRICT_BASE64 = /^[A-Za-z0-9+/_-]+={0,2}$/;

function isJwtAlgorithm(value: string): value is JwtAlgorithm {
  return Object.hasOwn(ALGORITHM_SPECS, value);
}

function parseJsonObject(
  text: string,
  label: string
): { ok: true; value: Record<string, unknown> } | SigningFailure {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, message: `The JWT ${label} is not valid JSON.` };
  }
  if (!isRecord(parsed)) {
    return { ok: false, message: `The JWT ${label} must be a JSON object.` };
  }
  return { ok: true, value: parsed };
}

function decodeSecret(
  secret: string,
  encoding: 'utf8' | 'base64'
): { ok: true; bytes: Buffer } | SigningFailure {
  if (secret.length === 0) {
    return { ok: false, message: 'A non-empty secret is required for HMAC signing.' };
  }
  if (encoding === 'utf8') {
    return { ok: true, bytes: Buffer.from(secret, 'utf8') };
  }
  if (
    secret.length % 4 === 1 ||
    (secret.includes('=') && secret.length % 4 !== 0) ||
    !STRICT_BASE64.test(secret)
  ) {
    return { ok: false, message: 'The base64 secret contains invalid characters or padding.' };
  }
  const bytes = Buffer.from(secret, 'base64');
  if (bytes.length === 0) {
    return { ok: false, message: 'A non-empty secret is required for HMAC signing.' };
  }
  return { ok: true, bytes };
}

/** Adds members to the text of an object, so that what the user wrote, such as a long number, stays as written. */
function withMembers(objectText: string, members: Readonly<Record<string, unknown>>): string {
  const open = objectText.trim().slice(0, -1).trimEnd();
  return `${open}${open === '{' ? '' : ','}${JSON.stringify(members).slice(1)}`;
}

function prepareHeaderJson(
  algorithm: JwtAlgorithm,
  rawHeader: string | undefined
): { ok: true; json: string } | SigningFailure {
  if (rawHeader === undefined) {
    return { ok: true, json: JSON.stringify({ alg: algorithm, typ: 'JWT' }) };
  }
  const parsed = parseJsonObject(rawHeader, 'header');
  if (!parsed.ok) return parsed;
  const headerObj = parsed.value;
  if (Object.hasOwn(headerObj, 'alg')) {
    if (headerObj.alg !== algorithm) {
      return {
        ok: false,
        message: 'The JWT header "alg" field does not match the selected algorithm.'
      };
    }
    // Preserve exact user formatting when no fields need to be added.
    return { ok: true, json: rawHeader };
  }
  const missing = { alg: algorithm, ...(Object.hasOwn(headerObj, 'typ') ? {} : { typ: 'JWT' }) };
  return { ok: true, json: withMembers(rawHeader, missing) };
}

function prepareClaimsJson(
  rawClaims: string,
  now: number,
  includeIat: boolean,
  expiresInSeconds: number | undefined
): { ok: true; json: string } | SigningFailure {
  const parsed = parseJsonObject(rawClaims, 'claims');
  if (!parsed.ok) return parsed;
  const needsIat = includeIat && !Object.hasOwn(parsed.value, 'iat');
  const needsExp = expiresInSeconds !== undefined && !Object.hasOwn(parsed.value, 'exp');
  if (
    expiresInSeconds !== undefined &&
    (!Number.isFinite(expiresInSeconds) || expiresInSeconds <= 0)
  ) {
    return { ok: false, message: 'The JWT expiration must be a positive number of seconds.' };
  }
  if (!needsIat && !needsExp) return { ok: true, json: rawClaims };
  const nowSeconds = Math.floor(now / 1000);
  return {
    ok: true,
    json: withMembers(rawClaims, {
      ...(needsIat ? { iat: nowSeconds } : {}),
      ...(needsExp ? { exp: nowSeconds + Math.floor(expiresInSeconds) } : {})
    })
  };
}

function validateAsymmetricKey(
  algorithm: JwtAlgorithm,
  spec: Exclude<AlgorithmSpec, { family: 'hmac' }>,
  key: KeyObject
): SigningFailure | undefined {
  const keyType = key.asymmetricKeyType;
  switch (spec.family) {
    case 'rsa': {
      if (keyType !== 'rsa') {
        return { ok: false, message: `Algorithm ${algorithm} requires an RSA private key.` };
      }
      const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
      if (bits < MIN_RSA_BITS) {
        return { ok: false, message: 'RSA private keys must be at least 2048 bits.' };
      }
      return undefined;
    }
    case 'pss': {
      if (keyType !== 'rsa' && keyType !== 'rsa-pss') {
        return { ok: false, message: `Algorithm ${algorithm} requires an RSA private key.` };
      }
      const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
      if (bits < MIN_RSA_BITS) {
        return { ok: false, message: 'RSA private keys must be at least 2048 bits.' };
      }
      return undefined;
    }
    case 'ec': {
      if (keyType !== 'ec') {
        return {
          ok: false,
          message: `Algorithm ${algorithm} requires an EC private key on curve ${spec.curveLabel}.`
        };
      }
      if (key.asymmetricKeyDetails?.namedCurve !== spec.curve) {
        return {
          ok: false,
          message: `Algorithm ${algorithm} requires an EC private key on curve ${spec.curveLabel}.`
        };
      }
      return undefined;
    }
    case 'eddsa': {
      if (keyType !== 'ed25519' && keyType !== 'ed448') {
        return {
          ok: false,
          message: 'Algorithm EdDSA requires an Ed25519 or Ed448 private key.'
        };
      }
      return undefined;
    }
    default:
      return spec satisfies never;
  }
}

function signAsymmetric(
  spec: Exclude<AlgorithmSpec, { family: 'hmac' }>,
  signingInput: Buffer,
  key: KeyObject
): { ok: true; signature: Buffer } | SigningFailure {
  try {
    switch (spec.family) {
      case 'rsa':
        return { ok: true, signature: sign(spec.digest, signingInput, key) };
      case 'pss':
        return {
          ok: true,
          signature: sign(spec.digest, signingInput, {
            key,
            padding: constants.RSA_PKCS1_PSS_PADDING,
            saltLength: constants.RSA_PSS_SALTLEN_DIGEST
          })
        };
      case 'ec':
        // JWS requires fixed-width r || s (IEEE P1363), not ASN.1 DER.
        return {
          ok: true,
          signature: sign(spec.digest, signingInput, { key, dsaEncoding: 'ieee-p1363' })
        };
      case 'eddsa':
        return { ok: true, signature: sign(null, signingInput, key) };
      default:
        return spec satisfies never;
    }
  } catch {
    return {
      ok: false,
      message: 'The key could not sign the JWT with the selected algorithm.'
    };
  }
}

/** Signs a compact JWS/JWT token using `node:crypto` with no clock or randomness beyond the signature algorithm itself. */
export function signJwt(input: SignJwtInput): JwtSignResult {
  if (input.algorithm.toLowerCase() === 'none') {
    return {
      ok: false,
      message: 'The "none" algorithm is not allowed because it produces unsigned tokens.'
    };
  }
  if (!isJwtAlgorithm(input.algorithm)) {
    return { ok: false, message: `Unsupported JWT signing algorithm "${input.algorithm}".` };
  }
  if (!Number.isFinite(input.now)) {
    return { ok: false, message: 'The current time for JWT signing must be a valid timestamp.' };
  }
  const spec = ALGORITHM_SPECS[input.algorithm];
  const headerResult = prepareHeaderJson(input.algorithm, input.header);
  if (!headerResult.ok) return headerResult;
  const claimsResult = prepareClaimsJson(
    input.claims,
    input.now,
    input.includeIat ?? false,
    input.expiresInSeconds
  );
  if (!claimsResult.ok) return claimsResult;

  const encodedHeader = Buffer.from(headerResult.json, 'utf8').toString('base64url');
  const encodedClaims = Buffer.from(claimsResult.json, 'utf8').toString('base64url');
  const signingInput = `${encodedHeader}.${encodedClaims}`;

  if (spec.family === 'hmac') {
    if (input.key.kind !== 'secret') {
      return {
        ok: false,
        message: `Algorithm ${input.algorithm} requires a shared secret, not a PEM key.`
      };
    }
    const secret = decodeSecret(input.key.secret, input.key.encoding ?? 'utf8');
    if (!secret.ok) return secret;
    const signature = createHmac(spec.digest, secret.bytes)
      .update(signingInput, 'utf8')
      .digest('base64url');
    return { ok: true, token: `${signingInput}.${signature}` };
  }

  if (input.key.kind !== 'pem') {
    return {
      ok: false,
      message: `Algorithm ${input.algorithm} requires a PEM private key, not a shared secret.`
    };
  }
  const parsedKey = parsePemPrivateKey(input.key.pem);
  if (!parsedKey.ok) return parsedKey;
  const keyError = validateAsymmetricKey(input.algorithm, spec, parsedKey.key);
  if (keyError) return keyError;
  const signed = signAsymmetric(spec, Buffer.from(signingInput, 'utf8'), parsedKey.key);
  if (!signed.ok) return signed;
  return { ok: true, token: `${signingInput}.${signed.signature.toString('base64url')}` };
}
