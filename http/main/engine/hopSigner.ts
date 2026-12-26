import { createHash, randomBytes } from 'node:crypto';
import type { OutgoingHeader } from '@ext/http/shared/headers';
import {
  plainText,
  secretNamesIn,
  secretText,
  withSpans,
  type MarkedText
} from '@ext/http/shared/markedText';
import { originOf } from '@ext/http/shared/origins';
import { textsOf, type BodyPiece } from '@ext/http/shared/requestBody';
import { usesSharedSecret, type PreparedSigning, type SigningAuth } from '@ext/http/shared/signing';
import { signAws } from '../signing/awsSignatureV4';
import { decodePercentUtf8, encodeRfc3986, type SignedHeader } from '../signing/common';
import {
  answerDigest,
  readDigestChallenge,
  type DigestAlgorithm,
  type DigestChallenge
} from '../signing/digestAuth';
import { signJwt } from '../signing/jwt';
import {
  ntlmAuthenticate,
  ntlmNegotiate,
  readNtlmChallenge,
  type NtlmChallenge
} from '../signing/ntlm';
import { signOAuth1, type OAuth1Field } from '../signing/oauth1';
import { KeptConnection } from './keptConnection';
import type { KnownSecrets } from './knownSecrets';
import type { OpenedBody } from './requestBody';

/** The name a signature has as a secret. */
const SIGNATURE = 'signature';
const FORM = 'application/x-www-form-urlencoded';
/** Of what a signature adds, these say nothing about the key. */
const OPEN_HEADERS = new Set(['x-amz-date', 'x-amz-content-sha256']);

const DIGEST_HASHES: Record<DigestAlgorithm, string> = {
  MD5: 'md5',
  'MD5-sess': 'md5',
  'SHA-256': 'sha256',
  'SHA-256-sess': 'sha256',
  'SHA-512-256': 'sha512-256',
  'SHA-512-256-sess': 'sha512-256'
};

export interface HopToSign {
  method: string;
  url: MarkedText;
  /** What the user and the sign-in set. A proxy may change the ones the engine adds, which would break a signature. */
  headers: readonly OutgoingHeader[];
  body?: OpenedBody;
  pieces?: readonly BodyPiece[];
}

export interface SignedHop extends Pick<HopToSign, 'url' | 'headers'> {
  /** The body stays here until the server let the connection in. */
  leavesOutBody?: boolean;
}

type Signer<K extends SigningAuth['kind']> = Extract<SigningAuth, { kind: K }>;

/** The nonce of a server, and how often it was used. */
interface DigestUse {
  challenge: DigestChallenge;
  cnonce: string;
  count: number;
}

/** Where the three messages of NTLM are. `open` is a server that asked for nothing. */
type NtlmState =
  { step: 'negotiate' } | { step: 'open' } | { step: 'authenticate'; challenge: NtlmChallenge };

async function hashOf(
  algorithm: string,
  body: OpenedBody | undefined,
  signal: AbortSignal
): Promise<string> {
  const hash = createHash(algorithm);
  if (body) {
    for await (const chunk of body.chunks()) {
      signal.throwIfAborted();
      hash.update(chunk);
    }
  }
  return hash.digest('hex');
}

/** What a server sees in its request line. */
const targetOf = (url: string): string => {
  const { pathname, search } = new URL(url);
  return pathname + search;
};

/** The fields of a form that is sent as text. A signature of OAuth 1.0 covers them, and no other body. */
function formFieldsOf({ headers, pieces = [] }: HopToSign): OAuth1Field[] | undefined {
  const type = headers.find(({ name }) => name.toLowerCase() === 'content-type')?.value.text ?? '';
  if (type.split(';')[0].trim().toLowerCase() !== FORM) return undefined;
  if (pieces.some(({ kind }) => kind === 'file')) {
    throw new Error('OAuth 1.0 signs the fields of a form, and cannot sign a form from a file.');
  }
  const text = textsOf(pieces)
    .map(piece => piece.text)
    .join('');
  return text
    .split('&')
    .filter(pair => pair !== '')
    .map(pair => {
      const equals = pair.indexOf('=');
      const [name, value] =
        equals === -1 ? [pair, ''] : [pair.slice(0, equals), pair.slice(equals + 1)];
      return { name: decodePercentUtf8(name, true), value: decodePercentUtf8(value, true) };
    });
}

function withHeaders(
  headers: readonly OutgoingHeader[],
  added: readonly OutgoingHeader[]
): OutgoingHeader[] {
  const replaced = new Set(added.map(({ name }) => name.toLowerCase()));
  return [...headers.filter(({ name }) => !replaced.has(name.toLowerCase())), ...added];
}

/** Signs the hops of one send. It goes by what is really sent, and answers a server that asks for Digest. */
export class HopSigner {
  private digest?: DigestUse;
  private ntlm: NtlmState = { step: 'negotiate' };
  /** For a sign-in that belongs to its connection. */
  private kept?: KeptConnection;
  private leftOutBody = false;
  /** How many challenges were taken for the hop that is being sent. */
  private taken = 0;

  constructor(
    private readonly signing: PreparedSigning,
    private readonly secrets: KnownSecrets
  ) {}

  /** A redirect starts over: another path can be behind another realm. */
  startHop(): void {
    this.taken = 0;
    this.ntlm = { step: 'negotiate' };
    this.close();
  }

  /** The connection that every message of the sign-in has to go through. */
  get connection(): KeptConnection | undefined {
    if (this.signing.signer.kind !== 'ntlm') return undefined;
    return (this.kept ??= new KeptConnection());
  }

  close(): void {
    this.kept?.close();
    this.kept = undefined;
  }

  /**
   * Whether to send the hop again, with an answer to the challenge of this reply. A server that refuses an answer asks
   * again in the same way: only when its nonce was too old is there a point in another one.
   */
  sendsAgain(status: number, challenges: readonly string[]): boolean {
    if (this.signing.signer.kind === 'ntlm') return this.takesNtlm(status, challenges);
    if (this.signing.signer.kind !== 'digest' || status !== 401 || this.taken >= 2) return false;
    const read = readDigestChallenge(challenges);
    if (!read.ok || (this.taken === 1 && !read.challenge.stale)) return false;
    this.taken += 1;
    this.digest = { challenge: read.challenge, cnonce: randomBytes(16).toString('hex'), count: 0 };
    return true;
  }

  private takesNtlm(status: number, challenges: readonly string[]): boolean {
    if (this.ntlm.step !== 'negotiate') return false;
    // It took the request without its body for the real one.
    if (status >= 200 && status < 300) {
      this.ntlm = { step: 'open' };
      return this.leftOutBody;
    }
    const read = status === 401 ? readNtlmChallenge(challenges) : undefined;
    if (!read?.ok) return false;
    this.ntlm = { step: 'authenticate', challenge: read.challenge };
    return true;
  }

  /** Throws when it cannot be signed, with a message that holds no secret. */
  async sign(hop: HopToSign, signal: AbortSignal): Promise<SignedHop> {
    const { signer } = this.signing;
    switch (signer.kind) {
      case 'digest':
        return this.digest ? this.answer(signer, this.digest, hop, signal) : hop;
      case 'ntlm':
        return this.signNtlm(signer, hop);
      case 'jwt':
        return this.signJwt(signer, hop);
      case 'aws':
        return this.signAws(signer, hop, signal);
      case 'oauth1':
        return this.signOAuth1(signer, hop);
      default:
        return signer satisfies never;
    }
  }

  private async answer(
    { username, password }: Signer<'digest'>,
    use: DigestUse,
    hop: HopToSign,
    signal: AbortSignal
  ): Promise<SignedHop> {
    use.count += 1;
    const { challenge, cnonce, count } = use;
    const answered = answerDigest({
      challenge,
      username,
      password,
      method: hop.method,
      uri: targetOf(hop.url.text),
      bodyHash:
        challenge.qop === 'auth-int'
          ? await hashOf(DIGEST_HASHES[challenge.algorithm], hop.body, signal)
          : undefined,
      cnonce,
      nonceCount: count
    });
    if (!answered.ok) throw new Error(answered.message);
    return { url: hop.url, headers: withHeaders(hop.headers, [this.credential(answered.header)]) };
  }

  private signNtlm({ username, password, domain }: Signer<'ntlm'>, hop: HopToSign): SignedHop {
    if (this.ntlm.step === 'open') return hop;
    if (this.ntlm.step === 'negotiate') {
      this.leftOutBody = hop.body !== undefined && hop.body.size > 0;
      const header = this.credential({ name: 'Authorization', value: ntlmNegotiate() });
      const headers = withHeaders(hop.headers, [header]);
      return { url: hop.url, headers, leavesOutBody: true };
    }
    const answered = ntlmAuthenticate({
      challenge: this.ntlm.challenge,
      username,
      password,
      domain,
      clientChallenge: randomBytes(8),
      now: Date.now()
    });
    if (!answered.ok) throw new Error(answered.message);
    this.secrets.learn([{ name: SIGNATURE, value: answered.header.slice('NTLM '.length) }]);
    const header = this.credential({ name: 'Authorization', value: answered.header });
    return { url: hop.url, headers: withHeaders(hop.headers, [header]) };
  }

  private signJwt(signer: Signer<'jwt'>, hop: HopToSign): SignedHop {
    const signed = signJwt({
      algorithm: signer.algorithm,
      key: usesSharedSecret(signer.algorithm)
        ? { kind: 'secret', secret: signer.key, encoding: signer.isKeyBase64 ? 'base64' : 'utf8' }
        : { kind: 'pem', pem: signer.key },
      header: signer.header,
      claims: signer.claims,
      now: Date.now(),
      expiresInSeconds: signer.lifetimeSeconds,
      includeIat: signer.lifetimeSeconds !== undefined
    });
    if (!signed.ok) throw new Error(signed.message);
    this.secrets.learn([{ name: SIGNATURE, value: signed.token }]);
    const header = this.credential({ name: 'Authorization', value: `Bearer ${signed.token}` });
    return { url: hop.url, headers: withHeaders(hop.headers, [header]) };
  }

  private async signAws(
    signer: Signer<'aws'>,
    hop: HopToSign,
    signal: AbortSignal
  ): Promise<SignedHop> {
    const signed = signAws({
      method: hop.method,
      url: hop.url.text,
      headers: hop.headers.map(({ name, value }) => ({ name, value: value.text })),
      payloadHash: await hashOf('sha256', hop.body, signal),
      accessKeyId: signer.accessKeyId,
      secretAccessKey: signer.secretAccessKey,
      sessionToken: signer.sessionToken || undefined,
      region: signer.region,
      service: signer.service,
      now: Date.now()
    });
    if (!signed.ok) throw new Error(signed.message);
    return {
      url: this.marked(signed.url, hop.url),
      headers: withHeaders(
        hop.headers,
        signed.headers.map(header =>
          OPEN_HEADERS.has(header.name.toLowerCase())
            ? { name: header.name, value: plainText(header.value) }
            : this.credential(header)
        )
      )
    };
  }

  private signOAuth1(signer: Signer<'oauth1'>, hop: HopToSign): SignedHop {
    const signed = signOAuth1({
      method: hop.method,
      url: hop.url.text,
      formFields: formFieldsOf(hop),
      consumerKey: signer.consumerKey,
      consumerSecret: signer.consumerSecret,
      token: signer.token || undefined,
      tokenSecret: signer.tokenSecret || undefined,
      signatureMethod: signer.signatureMethod,
      realm: signer.realm,
      timestamp: Math.floor(Date.now() / 1000),
      nonce: randomBytes(16).toString('hex'),
      placement: signer.placement
    });
    if (!signed.ok) throw new Error(signed.message);
    if (signed.placement === 'header') {
      return { url: hop.url, headers: withHeaders(hop.headers, [this.credential(signed.header)]) };
    }
    const signature = signed.params.find(({ name }) => name === 'oauth_signature')?.value ?? '';
    this.secrets.learn([{ name: SIGNATURE, value: signature }]);
    const query = signed.params
      .map(({ name, value }) => `${encodeRfc3986(name)}=${encodeRfc3986(value)}`)
      .join('&');
    const url = `${hop.url.text}${hop.url.text.includes('?') ? '&' : '?'}${query}`;
    return { url: this.marked(url, hop.url), headers: [...hop.headers] };
  }

  /** From here on a server that repeats the header does not show it. */
  private credential({ name, value }: SignedHeader): OutgoingHeader {
    this.secrets.learn([{ name: SIGNATURE, value }]);
    return { name, value: secretText(value, SIGNATURE), isCredential: true };
  }

  /** An address written anew, with the secrets of the one it was made from. One that is not found again hides the rest. */
  private marked(url: string, before: MarkedText): MarkedText {
    if (url === before.text) return before;
    const found = this.secrets.find(url);
    const seen = new Set(secretNamesIn(found));
    const missing = secretNamesIn(before).filter(name => !seen.has(name));
    if (missing.length === 0) return found;
    const start = (originOf(url) ?? '').length;
    return withSpans(url, [...found.secrets, { start, end: url.length, names: missing }]);
  }
}
