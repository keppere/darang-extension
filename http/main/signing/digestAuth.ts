import { createHash } from 'node:crypto';
import { percentEncode } from '@ext/http/shared/percentEncoding';
import {
  escapeQuotedString,
  hasControlChars,
  isSafeHeaderText,
  isValidHttpMethod,
  parseAuthChallenges,
  type AuthChallenge,
  type SignedHeader,
  type SigningFailure
} from './common';

export type DigestAlgorithm =
  'MD5' | 'MD5-sess' | 'SHA-256' | 'SHA-256-sess' | 'SHA-512-256' | 'SHA-512-256-sess';

export type DigestQop = 'auth' | 'auth-int';

export interface DigestChallenge {
  realm: string;
  nonce: string;
  algorithm: DigestAlgorithm;
  /** Absent when the server omitted `qop` (RFC 2069 compatibility mode). */
  qop?: DigestQop;
  opaque?: string;
  stale: boolean;
  userhash: boolean;
  charset?: 'UTF-8';
  domain?: string;
}

export type ReadDigestChallengeResult = { ok: true; challenge: DigestChallenge } | SigningFailure;

export interface AnswerDigestInput {
  challenge: DigestChallenge;
  username: string;
  password: string;
  method: string;
  uri: string;
  /** Lowercase or uppercase hex digest of the entity body using the challenge's hash algorithm; required for `qop=auth-int`. */
  bodyHash?: string;
  /** Client nonce; required when `qop` is set or the algorithm is `-sess`. */
  cnonce: string;
  /** Positive integer nonce counter (1..0xffffffff); used when `qop` is set. */
  nonceCount: number;
}

export type AnswerDigestResult = { ok: true; header: SignedHeader } | SigningFailure;

interface AlgorithmMeta {
  canonical: DigestAlgorithm;
  hash: 'md5' | 'sha256' | 'sha512-256';
  hexLength: number;
  isSess: boolean;
  rank: number;
}

/** A map, because the server names the algorithm and a name such as `constructor` is found on every object. */
const ALGORITHMS = new Map<string, AlgorithmMeta>(
  Object.entries({
    'sha-512-256': {
      canonical: 'SHA-512-256',
      hash: 'sha512-256',
      hexLength: 64,
      isSess: false,
      rank: 3
    },
    'sha-512-256-sess': {
      canonical: 'SHA-512-256-sess',
      hash: 'sha512-256',
      hexLength: 64,
      isSess: true,
      rank: 3
    },
    'sha-256': {
      canonical: 'SHA-256',
      hash: 'sha256',
      hexLength: 64,
      isSess: false,
      rank: 2
    },
    'sha-256-sess': {
      canonical: 'SHA-256-sess',
      hash: 'sha256',
      hexLength: 64,
      isSess: true,
      rank: 2
    },
    md5: { canonical: 'MD5', hash: 'md5', hexLength: 32, isSess: false, rank: 1 },
    'md5-sess': { canonical: 'MD5-sess', hash: 'md5', hexLength: 32, isSess: true, rank: 1 }
  } satisfies Record<string, AlgorithmMeta>)
);

const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;
const HEX_STRING = /^[0-9a-fA-F]+$/;
/** RFC 8187 `attr-char` exclusion set for `username*=UTF-8''...`. */
const NOT_RFC8187_ATTR_CHAR = /[^A-Za-z0-9!#$&+\-.^_`|~]+/g;

function digestHash(algorithm: AlgorithmMeta['hash'], text: string): string {
  return createHash(algorithm).update(text, 'utf8').digest('hex');
}

function selectQop(rawQop: string | undefined): { ok: true; qop?: DigestQop } | { ok: false } {
  if (rawQop === undefined) return { ok: true, qop: undefined };
  const offered = new Set(
    rawQop
      .split(',')
      .map(part => part.trim().toLowerCase())
      .filter(part => part !== '')
  );
  if (offered.has('auth')) return { ok: true, qop: 'auth' };
  if (offered.has('auth-int')) return { ok: true, qop: 'auth-int' };
  return { ok: false };
}

function parseSingleDigestChallenge(
  raw: AuthChallenge
): { challenge: DigestChallenge; rank: number } | undefined {
  if (raw.scheme !== 'digest' || raw.token68 !== undefined) return undefined;
  const realm = raw.params.get('realm');
  const nonce = raw.params.get('nonce');
  if (realm === undefined || nonce === undefined || nonce === '') return undefined;
  if (!isSafeHeaderText(realm) || !isSafeHeaderText(nonce)) return undefined;

  const opaque = raw.params.get('opaque');
  if (opaque !== undefined && !isSafeHeaderText(opaque)) return undefined;

  const algName = (raw.params.get('algorithm') ?? 'MD5').toLowerCase();
  const algMeta = ALGORITHMS.get(algName);
  if (algMeta === undefined) return undefined;

  const qopChoice = selectQop(raw.params.get('qop'));
  if (!qopChoice.ok) return undefined;

  const charset = raw.params.get('charset')?.toUpperCase() === 'UTF-8' ? 'UTF-8' : undefined;
  const domain = raw.params.get('domain');
  if (domain !== undefined && hasControlChars(domain)) return undefined;

  return {
    rank: algMeta.rank,
    challenge: {
      realm,
      nonce,
      algorithm: algMeta.canonical,
      qop: qopChoice.qop,
      opaque,
      stale: raw.params.get('stale')?.toLowerCase() === 'true',
      userhash: raw.params.get('userhash')?.toLowerCase() === 'true',
      charset,
      domain
    }
  };
}

/**
 * Parses `WWW-Authenticate` header values and selects the strongest supported RFC 7616 Digest challenge.
 * Unknown algorithms, non-Digest schemes, and challenges with unsupported `qop` values are skipped.
 */
export function readDigestChallenge(
  wwwAuthenticateValues: readonly string[]
): ReadDigestChallengeResult {
  const parsed = parseAuthChallenges(wwwAuthenticateValues);
  let best: { challenge: DigestChallenge; rank: number } | undefined;
  let sawDigest = false;

  for (const candidate of parsed) {
    if (candidate.scheme === 'digest') sawDigest = true;
    const interpreted = parseSingleDigestChallenge(candidate);
    if (interpreted === undefined) continue;
    if (best === undefined || interpreted.rank > best.rank) {
      best = interpreted;
    }
  }

  if (best === undefined) {
    return {
      ok: false,
      message: sawDigest
        ? 'The server sent a Digest challenge that uses an unsupported algorithm, qop, or invalid parameters.'
        : 'The server response did not include a Digest authentication challenge.'
    };
  }
  return { ok: true, challenge: best.challenge };
}

function validateAnswerInput(
  input: AnswerDigestInput,
  algMeta: AlgorithmMeta
): SigningFailure | undefined {
  const { challenge, username, method, uri, bodyHash, cnonce, nonceCount } = input;
  if (!isValidHttpMethod(method)) {
    return { ok: false, message: 'The HTTP method is not valid for Digest authentication.' };
  }
  if (uri === '' || !isSafeHeaderText(uri)) {
    return {
      ok: false,
      message: 'The request URI is empty or contains invalid header characters.'
    };
  }
  if (hasControlChars(username)) {
    return { ok: false, message: 'The Digest username contains control characters.' };
  }
  if (!isSafeHeaderText(challenge.realm) || !isSafeHeaderText(challenge.nonce)) {
    return { ok: false, message: 'The Digest challenge contains invalid header characters.' };
  }
  if (challenge.opaque !== undefined && !isSafeHeaderText(challenge.opaque)) {
    return { ok: false, message: 'The Digest challenge opaque value contains invalid characters.' };
  }
  const needsCnonce = challenge.qop !== undefined || algMeta.isSess;
  if (needsCnonce && (cnonce === '' || !isSafeHeaderText(cnonce))) {
    return {
      ok: false,
      message: 'A valid client nonce (cnonce) is required for this Digest challenge.'
    };
  }
  if (challenge.qop !== undefined) {
    if (!Number.isInteger(nonceCount) || nonceCount < 1 || nonceCount > 0xffffffff) {
      return {
        ok: false,
        message: 'The Digest nonce count must be an integer between 1 and 4294967295.'
      };
    }
  }
  if (challenge.qop === 'auth-int') {
    if (
      bodyHash === undefined ||
      bodyHash.length !== algMeta.hexLength ||
      !HEX_STRING.test(bodyHash)
    ) {
      return {
        ok: false,
        message: `Digest qop="auth-int" requires a ${algMeta.hexLength}-character hex ${challenge.algorithm} hash of the request body.`
      };
    }
  }
  return undefined;
}

function formatUsernameParam(
  username: string,
  challenge: DigestChallenge,
  hashAlg: AlgorithmMeta['hash']
): string {
  if (challenge.userhash) {
    const hashed = digestHash(hashAlg, `${username}:${challenge.realm}`);
    return `username="${hashed}"`;
  }
  if (PRINTABLE_ASCII.test(username)) {
    return `username="${escapeQuotedString(username)}"`;
  }
  return `username*=UTF-8''${percentEncode(username, NOT_RFC8187_ATTR_CHAR)}`;
}

/** Computes the RFC 7616 / RFC 2069 `Authorization` header for a single Digest-authenticated request. */
export function answerDigest(input: AnswerDigestInput): AnswerDigestResult {
  const { challenge, username, password, method, uri, bodyHash, cnonce, nonceCount } = input;
  const algMeta = ALGORITHMS.get(challenge.algorithm.toLowerCase());
  if (algMeta === undefined) {
    return { ok: false, message: `Unsupported Digest algorithm "${challenge.algorithm}".` };
  }
  const error = validateAnswerInput(input, algMeta);
  if (error) return error;

  const baseHa1 = digestHash(algMeta.hash, `${username}:${challenge.realm}:${password}`);
  const ha1 = algMeta.isSess
    ? digestHash(algMeta.hash, `${baseHa1}:${challenge.nonce}:${cnonce}`)
    : baseHa1;

  const ha2 =
    challenge.qop === 'auth-int' && bodyHash !== undefined
      ? digestHash(algMeta.hash, `${method}:${uri}:${bodyHash.toLowerCase()}`)
      : digestHash(algMeta.hash, `${method}:${uri}`);

  const nc = challenge.qop !== undefined ? nonceCount.toString(16).padStart(8, '0') : undefined;
  const response =
    challenge.qop !== undefined && nc !== undefined
      ? digestHash(
          algMeta.hash,
          `${ha1}:${challenge.nonce}:${nc}:${cnonce}:${challenge.qop}:${ha2}`
        )
      : digestHash(algMeta.hash, `${ha1}:${challenge.nonce}:${ha2}`);

  const parts: string[] = [
    formatUsernameParam(username, challenge, algMeta.hash),
    `realm="${escapeQuotedString(challenge.realm)}"`,
    `nonce="${escapeQuotedString(challenge.nonce)}"`,
    `uri="${escapeQuotedString(uri)}"`,
    `algorithm=${challenge.algorithm}`
  ];
  if (challenge.qop !== undefined && nc !== undefined) {
    parts.push(`qop=${challenge.qop}`, `nc=${nc}`, `cnonce="${escapeQuotedString(cnonce)}"`);
  } else if (algMeta.isSess) {
    parts.push(`cnonce="${escapeQuotedString(cnonce)}"`);
  }
  parts.push(`response="${response}"`);
  if (challenge.opaque !== undefined) {
    parts.push(`opaque="${escapeQuotedString(challenge.opaque)}"`);
  }
  if (challenge.userhash) {
    parts.push('userhash=true');
  }

  return {
    ok: true,
    header: { name: 'Authorization', value: `Digest ${parts.join(', ')}` }
  };
}
