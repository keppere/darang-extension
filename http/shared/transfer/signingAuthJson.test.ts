import { describe, expect, it } from 'vitest';
import type { HttpAuth } from '@ext/http/shared/collection.types';
import type { SigningAuth } from '@ext/http/shared/signing';
import { parseCurl } from './parseCurl';
import { readSigningAuth, writeSigningAuth } from './signingAuthJson';
import { writeCurl } from './writeCurl';

const read = (type: string, settings: Record<string, string>): HttpAuth | undefined =>
  readSigningAuth(type, new Map(Object.entries(settings)));

const AWS: SigningAuth = {
  kind: 'aws',
  accessKeyId: 'AKIDEXAMPLE',
  secretAccessKey: '{{awsKey}}',
  sessionToken: '{{awsToken}}',
  region: 'eu-central-1',
  service: 's3'
};
const DIGEST: SigningAuth = { kind: 'digest', username: 'ada', password: '{{password}}' };

describe('sign-ins that sign, in collection JSON', () => {
  it.each<SigningAuth>([
    DIGEST,
    AWS,
    {
      kind: 'jwt',
      algorithm: 'HS512',
      key: '{{key}}',
      isKeyBase64: true,
      claims: '{"sub":"1"}',
      header: '{"kid":"a"}',
      lifetimeSeconds: 60
    },
    { kind: 'jwt', algorithm: 'RS256', key: '{{pem}}', claims: '{}' },
    {
      kind: 'oauth1',
      signatureMethod: 'RSA-SHA1',
      placement: 'query',
      consumerKey: 'ck',
      consumerSecret: '{{pem}}',
      token: 't',
      tokenSecret: '{{tokenSecret}}',
      realm: 'photos'
    }
  ])('come back as they were: $kind $algorithm', auth => {
    const written = writeSigningAuth(auth);
    const type = String(written.type);
    const entries = written[type] as { key: string; value: unknown }[];
    expect(read(type, Object.fromEntries(entries.map(e => [e.key, String(e.value)])))).toEqual(
      auth
    );
  });

  it('are left alone when they ask for what Darang does not do', () => {
    expect(read('awsv4', { accessKey: 'a', addAuthDataToQuery: 'true' })).toBeUndefined();
    expect(read('jwt', { algorithm: 'HS256', addTokenTo: 'queryParam' })).toBeUndefined();
    expect(read('jwt', { algorithm: 'none' })).toBeUndefined();
    expect(read('jwt', { headerPrefix: 'JWT' })).toBeUndefined();
    expect(read('jwt', { headerPrefix: '' })).toBeUndefined();
    expect(read('jwt', { addTokenTo: 'body' })).toBeUndefined();
    expect(read('oauth1', { signatureMethod: 'HMAC-MD5' })).toBeUndefined();
    expect(read('oauth1', { includeBodyHash: 'true' })).toBeUndefined();
  });
});

it('takes no lifetime that never ends', () => {
  expect(read('jwt', { lifetimeSeconds: '1e400' })).not.toHaveProperty('lifetimeSeconds');
});

it('writes and reads NTLM as cURL does, with the domain before the name', () => {
  const auth = { kind: 'ntlm', username: 'ada', password: '{{p}}', domain: 'EXAMPLE' } as const;
  expect(read('ntlm', { username: 'ada', password: '{{p}}', domain: 'EXAMPLE' })).toEqual(auth);
  const written = writeCurl({
    method: 'GET',
    url: 'https://a.test',
    params: [],
    headers: [],
    auth
  });
  if (!written.ok) throw new Error('not written');
  expect(written.command).toContain('--ntlm');
  expect(written.command).toContain(`-u 'EXAMPLE\\ada:{{p}}'`);
  const withColon = writeCurl({
    method: 'GET',
    url: 'https://a.test',
    params: [],
    headers: [],
    auth: { ...auth, domain: 'EX:1' }
  });
  expect(withColon.ok && withColon.command).not.toContain('--ntlm');
  const again = parseCurl(`curl --ntlm -u 'EXAMPLE\\ada:pass-word-1' https://a.test`);
  expect(again.ok && again.request.auth).toMatchObject({ username: 'ada', domain: 'EXAMPLE' });
});

describe('sign-ins that sign, in a cURL command', () => {
  const request = { method: 'GET', url: 'https://a.test/x', params: [], headers: [] };

  it('are written with the options cURL has for them', () => {
    const digest = writeCurl({ ...request, auth: DIGEST });
    expect(digest.ok && digest.command).toContain(`--digest`);
    const aws = writeCurl({ ...request, auth: AWS });
    expect(aws.ok && aws.command).toContain(`--aws-sigv4 'aws:amz:eu-central-1:s3'`);
    expect(aws.ok && aws.command).toContain(`X-Amz-Security-Token: {{awsToken}}`);
  });

  it('are left out with a note when it has none', () => {
    const exported = writeCurl({
      ...request,
      auth: { kind: 'jwt', algorithm: 'HS256', key: '{{k}}', claims: '{}' }
    });
    expect(exported.ok && exported.notes).toContainEqual({ kind: 'signed-sign-in-omitted' });
    expect(exported.ok && exported.command).not.toContain('{{k}}');
    const colon = writeCurl({ ...request, auth: { ...AWS, service: 's3:x' } });
    expect(colon.ok && colon.notes).toContainEqual({ kind: 'signed-sign-in-omitted' });
    expect(parseCurl('curl --aws-sigv4 aws:amz:r:s:x -u a:b https://a.test')).not.toMatchObject({
      request: { auth: { kind: 'aws' } }
    });
  });

  it('are read, with their credentials made secrets', () => {
    const digest = parseCurl(`curl --digest -u ada:pass-word-1 https://a.test/x`);
    expect(digest.ok && digest.request.auth).toMatchObject({ kind: 'digest', username: 'ada' });
    const aws = parseCurl(
      `curl -u AKIDEXAMPLE:wJalrXUtnFEMI -H 'X-Amz-Security-Token: tok-12345' -H 'X-One: 1' ` +
        `--aws-sigv4 aws:amz:us-east-1:s3 https://a.test/x`
    );
    if (!aws.ok) throw new Error(aws.message);
    expect(aws.request.auth).toMatchObject({ kind: 'aws', region: 'us-east-1', service: 's3' });
    expect(aws.request.headers.map(({ name }) => name)).toEqual(['X-One']);
    expect(JSON.stringify([aws.request, digest])).not.toMatch(/wJalrXUtnFEMI|tok-12345/);
    expect(aws.secrets.map(({ value }) => value)).toEqual(['wJalrXUtnFEMI', 'tok-12345']);
  });
});
