import { isRecord } from '@shared/utils/guards';
import type { HttpAuth, HttpNtlm } from './collection.types';
import { secretNamesIn, type MarkedText } from './markedText';
import {
  fillText,
  parseTemplate,
  type FillProblem,
  type Filled,
  type SignInField,
  type VariableScope
} from './variables';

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

/** The others sign with a private key instead of a shared secret. */
export const usesSharedSecret = (algorithm: JwtAlgorithm): boolean => algorithm.startsWith('HS');

/** What a JWT takes as the text of a JSON object. */
export type JwtPart = 'claims' | 'header';

export function readJwtPart(
  text: string,
  part: JwtPart
): { ok: true; value: Record<string, unknown> } | { ok: false; problem: string } {
  const subject = part === 'claims' ? 'The JWT claims are' : 'The JWT header is';
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, problem: `${subject} not valid JSON.` };
  }
  return isRecord(value)
    ? { ok: true, value }
    : { ok: false, problem: `${subject} not a JSON object.` };
}

/** What is wrong with it as it is typed. With a `{{name}}` in it, only the text that is sent can tell. */
export function jwtPartProblem(template: string, part: JwtPart): string | undefined {
  if (parseTemplate(template).some(({ kind }) => kind === 'variable')) return undefined;
  const read = readJwtPart(template, part);
  return read.ok ? undefined : read.problem;
}

export const OAUTH1_SIGNATURE_METHODS = [
  'HMAC-SHA1',
  'HMAC-SHA256',
  'RSA-SHA1',
  'PLAINTEXT'
] as const;

export type OAuth1SignatureMethod = (typeof OAUTH1_SIGNATURE_METHODS)[number];

/** The ways to sign in whose credential is computed for each hop, by the engine: it depends on what is sent. */
export type SigningAuth = Extract<HttpAuth, { kind: 'digest' | 'jwt' | 'aws' | 'oauth1' | 'ntlm' }>;

/** A sign-in with its variables filled in, and what of it is secret. It goes to the engine and nowhere else. */
export interface PreparedSigning {
  signer: SigningAuth;
  /** Names of the secrets in it: a server that gets the signature can try to guess them. */
  secrets: string[];
}

/** `EXAMPLE\\ada`, as Windows writes it, names the domain as well. */
export function accountOf(written: string, domain: string): Pick<HttpNtlm, 'username' | 'domain'> {
  const slash = written.indexOf('\\');
  return domain === '' && slash > 0
    ? { domain: written.slice(0, slash), username: written.slice(slash + 1) }
    : { domain, username: written };
}

/** Where the signature goes: into the `Authorization` header, or into the URL. */
export const placeOfSignature = (signer: SigningAuth): 'header' | 'query' =>
  signer.kind === 'oauth1' ? signer.placement : 'header';

/** The fields without which there is nothing to sign with. */
function missingField(auth: SigningAuth): SignInField | undefined {
  const required: [string, SignInField][] = [];
  switch (auth.kind) {
    case 'digest':
    case 'ntlm':
      required.push([auth.username, 'user-name']);
      break;
    case 'jwt':
      required.push([auth.key, 'signing-key']);
      break;
    case 'aws':
      required.push(
        [auth.accessKeyId, 'access-key-id'],
        [auth.secretAccessKey, 'secret-access-key'],
        [auth.region, 'region'],
        [auth.service, 'service']
      );
      break;
    case 'oauth1':
      required.push([auth.consumerKey, 'consumer-key']);
      break;
    default:
      return auth satisfies never;
  }
  return required.find(([value]) => value.trim() === '')?.[1];
}

export function fillSigning(auth: SigningAuth, scope: VariableScope): Filled<PreparedSigning> {
  const incomplete = (missing: SignInField): Filled<PreparedSigning> => ({
    ok: false,
    problems: [{ kind: 'sign-in-incomplete', missing }]
  });
  const missing = missingField(auth);
  if (missing) return incomplete(missing);

  const problems: FillProblem[] = [];
  const filled: MarkedText[] = [];
  const fill = (template: string): string => {
    const result = fillText(template, scope);
    if (!result.ok) {
      problems.push(...result.problems);
      return '';
    }
    filled.push(result.value);
    return result.value.text;
  };
  /** Copied from a console, these often come with a space or a line break. */
  const fillTrimmed = (template: string): string => fill(template).trim();

  const signer = ((): SigningAuth => {
    switch (auth.kind) {
      case 'digest':
        return { kind: 'digest', username: fill(auth.username), password: fill(auth.password) };
      case 'ntlm':
        return {
          kind: 'ntlm',
          password: fill(auth.password),
          ...accountOf(fill(auth.username), fill(auth.domain))
        };
      case 'jwt':
        return {
          kind: 'jwt',
          algorithm: auth.algorithm,
          key: fill(auth.key),
          isKeyBase64: auth.isKeyBase64,
          claims: fill(auth.claims),
          header: auth.header === undefined ? undefined : fill(auth.header),
          lifetimeSeconds: auth.lifetimeSeconds
        };
      case 'aws':
        return {
          kind: 'aws',
          accessKeyId: fillTrimmed(auth.accessKeyId),
          secretAccessKey: fillTrimmed(auth.secretAccessKey),
          sessionToken: fillTrimmed(auth.sessionToken),
          region: fillTrimmed(auth.region),
          service: fillTrimmed(auth.service)
        };
      case 'oauth1':
        return {
          kind: 'oauth1',
          signatureMethod: auth.signatureMethod,
          placement: auth.placement,
          consumerKey: fill(auth.consumerKey),
          consumerSecret: fill(auth.consumerSecret),
          token: fill(auth.token),
          tokenSecret: fill(auth.tokenSecret),
          realm: auth.realm === undefined ? undefined : fill(auth.realm)
        };
      default:
        return auth satisfies never;
    }
  })();
  if (problems.length > 0) return { ok: false, problems };
  // A variable can be empty.
  const empty = missingField(signer);
  if (empty) return incomplete(empty);
  return { ok: true, value: { signer, secrets: secretNamesIn(...filled) } };
}
