import type { HttpAuth, HttpField } from '@ext/http/shared/collection.types';
import { accountOf } from '@ext/http/shared/signing';

/** `--digest`, `--ntlm` and `--aws-sigv4`: they say how the user name and password of `-u` are used, in any order. */
export type CurlAuthScheme =
  { kind: 'digest' } | { kind: 'ntlm' } | { kind: 'aws'; region: string; service: string };

const SESSION_TOKEN = 'x-amz-security-token';

/** `aws:amz:region:service`. Other providers name their headers in another way. */
export function readAwsScheme(value: string): CurlAuthScheme | undefined {
  const [provider, headerPrefix = 'amz', region = '', service = '', ...others] = value.split(':');
  const isAws = provider.toLowerCase() === 'aws' && headerPrefix.toLowerCase() === 'amz';
  return isAws && others.length === 0 ? { kind: 'aws', region, service } : undefined;
}

/** The sign-in of the whole command, and its headers without a session token that is part of it. */
export function curlSignIn(
  auth: HttpAuth | undefined,
  scheme: CurlAuthScheme | undefined,
  headers: HttpField[]
): { auth?: HttpAuth; headers: HttpField[] } {
  if (auth?.kind !== 'basic' || !scheme) return { auth, headers };
  const { username, password } = auth;
  if (scheme.kind === 'digest') return { auth: { kind: 'digest', username, password }, headers };
  if (scheme.kind === 'ntlm') {
    return { auth: { kind: 'ntlm', password, ...accountOf(username, '') }, headers };
  }
  const isSessionToken = ({ name }: HttpField): boolean => name.toLowerCase() === SESSION_TOKEN;
  return {
    auth: {
      kind: 'aws',
      accessKeyId: username,
      secretAccessKey: password,
      sessionToken: headers.find(isSessionToken)?.value ?? '',
      region: scheme.region,
      service: scheme.service
    },
    headers: headers.filter(header => !isSessionToken(header))
  };
}
