import { createHmac, generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildOAuth1BaseString, signOAuth1 } from './oauth1';

const rsa2048 = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ecKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

describe('signOAuth1 RFC 5849 vectors', () => {
  it('matches RFC 5849 §3.4.1.1 signature base string and HMAC-SHA1 signature', () => {
    const url = 'http://example.com:80/request?b5=%3D%253D&a3=a&c%40=&a2=r%20b';
    const formFields = [
      { name: 'c2', value: '' },
      { name: 'a3', value: '2 q' }
    ];
    const oauthParams = [
      { name: 'oauth_consumer_key', value: '9djdj82h48djs9d2' },
      { name: 'oauth_token', value: 'kkk9d7dh3k39sjv7' },
      { name: 'oauth_signature_method', value: 'HMAC-SHA1' },
      { name: 'oauth_timestamp', value: '137131201' },
      { name: 'oauth_nonce', value: '7d8f3e4a' }
    ];

    const baseString = buildOAuth1BaseString('POST', new URL(url), oauthParams, formFields);
    expect(baseString).toBe(
      'POST&http%3A%2F%2Fexample.com%2Frequest&' +
        'a2%3Dr%2520b%26a3%3D2%2520q%26a3%3Da%26b5%3D%253D%25253D%26c%2540%3D%26c2%3D%26' +
        'oauth_consumer_key%3D9djdj82h48djs9d2%26oauth_nonce%3D7d8f3e4a%26' +
        'oauth_signature_method%3DHMAC-SHA1%26oauth_timestamp%3D137131201%26' +
        'oauth_token%3Dkkk9d7dh3k39sjv7'
    );

    const signed = signOAuth1({
      method: 'POST',
      url,
      formFields,
      consumerKey: '9djdj82h48djs9d2',
      consumerSecret: 'j49sk3j29djd',
      token: 'kkk9d7dh3k39sjv7',
      tokenSecret: 'dh893hdasih9',
      signatureMethod: 'HMAC-SHA1',
      realm: 'Example',
      timestamp: '137131201',
      nonce: '7d8f3e4a',
      placement: 'header',
      includeVersion: false
    });

    expect(signed.ok).toBe(true);
    if (!signed.ok || signed.placement !== 'header') return;
    expect(signed.header.value).toBe(
      'OAuth realm="Example", oauth_consumer_key="9djdj82h48djs9d2", ' +
        'oauth_token="kkk9d7dh3k39sjv7", oauth_signature_method="HMAC-SHA1", ' +
        'oauth_timestamp="137131201", oauth_nonce="7d8f3e4a", ' +
        'oauth_signature="r6%2FTJjbCOr97%2F%2BUU0NsvSne7s5g%3D"'
    );
  });

  it('matches RFC 5849 §1.2 PLAINTEXT over HTTPS', () => {
    const signed = signOAuth1({
      method: 'GET',
      url: 'https://photos.example.net/photos?file=vacation.jpg&size=original',
      consumerKey: 'dpf43f3p2l4k3l03',
      consumerSecret: 'kd94hf93k423kf44',
      token: 'hh5s93j4hdidpola',
      tokenSecret: 'pfkkdhi9sl3r4s00',
      signatureMethod: 'PLAINTEXT',
      realm: 'Photos',
      timestamp: '137131202',
      nonce: 'chapoH',
      placement: 'header',
      includeVersion: false
    });

    expect(signed.ok).toBe(true);
    if (!signed.ok || signed.placement !== 'header') return;
    expect(signed.header.value).toContain('realm="Photos"');
    expect(signed.header.value).toContain('oauth_signature_method="PLAINTEXT"');
    expect(signed.header.value).toContain('oauth_signature="kd94hf93k423kf44%26pfkkdhi9sl3r4s00"');
  });

  it('matches RFC 5849 §3.1 / OAuth 1.0a A.5.1 with oauth_version="1.0"', () => {
    const signed = signOAuth1({
      method: 'GET',
      url: 'http://photos.example.net/photos?file=vacation.jpg&size=original',
      consumerKey: 'dpf43f3p2l4k3l03',
      consumerSecret: 'kd94hf93k423kf44',
      token: 'nnch734d00sl2jdk',
      tokenSecret: 'pfkkdhi9sl3r4s00',
      signatureMethod: 'HMAC-SHA1',
      timestamp: 1191242096,
      nonce: 'kllo9940pd9333jh',
      placement: 'query'
    });

    expect(signed.ok).toBe(true);
    if (!signed.ok || signed.placement !== 'query') return;
    const byName = new Map(signed.params.map(p => [p.name, p.value]));
    expect(byName.get('oauth_version')).toBe('1.0');
    expect(byName.get('oauth_signature')).toBe('tR3+Ty81lMeYAr/Fid0kMTYa/WM=');
  });
});

describe('signOAuth1 methods, placements, and validation', () => {
  it('signs with HMAC-SHA256 and RSA-SHA1 and supports oauth_body_hash', () => {
    const input = {
      method: 'POST',
      url: 'https://api.example.com:8443/v1/items?tag=b&tag=a&space=hello+world',
      consumerKey: 'ck',
      consumerSecret: 'cs',
      token: 'tk',
      tokenSecret: 'ts',
      timestamp: 1700000000,
      nonce: 'n123',
      bodyHash: '2jmj7l5rSw0yVb/vlWAYkK/YBwk=',
      placement: 'form' as const
    };

    const hmac256 = signOAuth1({ ...input, signatureMethod: 'HMAC-SHA256' });
    expect(hmac256.ok).toBe(true);
    if (hmac256.ok && hmac256.placement === 'form') {
      const fields = hmac256.fields;
      const oauthOnly = fields.filter(f => f.name !== 'oauth_signature');
      const baseString = buildOAuth1BaseString('POST', new URL(input.url), oauthOnly);
      const expected = createHmac('sha256', 'cs&ts').update(baseString, 'utf8').digest('base64');
      expect(fields.find(f => f.name === 'oauth_signature')?.value).toBe(expected);
      expect(fields.find(f => f.name === 'oauth_body_hash')?.value).toBe(input.bodyHash);
    }

    const rsaPem = rsa2048.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const rsaSig = signOAuth1({
      ...input,
      consumerSecret: rsaPem,
      signatureMethod: 'RSA-SHA1',
      placement: 'query'
    });
    expect(rsaSig.ok).toBe(true);
    if (rsaSig.ok && rsaSig.placement === 'query') {
      const oauthOnly = rsaSig.params.filter(f => f.name !== 'oauth_signature');
      const sig = rsaSig.params.find(f => f.name === 'oauth_signature')?.value ?? '';
      const baseString = buildOAuth1BaseString('POST', new URL(input.url), oauthOnly);
      expect(
        verify(
          'sha1',
          Buffer.from(baseString, 'utf8'),
          rsa2048.publicKey,
          Buffer.from(sig, 'base64')
        )
      ).toBe(true);
    }
  });

  it('refuses PLAINTEXT over http, wrong keys for RSA-SHA1, and control characters', () => {
    const insecurePlaintext = signOAuth1({
      method: 'GET',
      url: 'http://api.example.com/resource',
      consumerKey: 'ck',
      consumerSecret: 'cs',
      signatureMethod: 'PLAINTEXT',
      timestamp: 1700000000,
      nonce: 'n1',
      placement: 'header'
    });
    expect(insecurePlaintext.ok).toBe(false);
    if (!insecurePlaintext.ok) expect(insecurePlaintext.message).toContain('HTTPS');

    const nonRsa = signOAuth1({
      method: 'GET',
      url: 'https://api.example.com/resource',
      consumerKey: 'ck',
      consumerSecret: ecKey.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      signatureMethod: 'RSA-SHA1',
      timestamp: 1700000000,
      nonce: 'n1',
      placement: 'header'
    });
    expect(nonRsa.ok).toBe(false);

    const badRealm = signOAuth1({
      method: 'GET',
      url: 'https://api.example.com/resource',
      consumerKey: 'ck',
      consumerSecret: 'cs',
      signatureMethod: 'HMAC-SHA1',
      realm: 'bad\r\nHeader: 1',
      timestamp: 1700000000,
      nonce: 'n1',
      placement: 'header'
    });
    expect(badRealm.ok).toBe(false);

    const badTimestamp = signOAuth1({
      method: 'GET',
      url: 'https://api.example.com/resource',
      consumerKey: 'ck',
      consumerSecret: 'cs',
      signatureMethod: 'HMAC-SHA1',
      timestamp: '123\n456',
      nonce: 'n1',
      placement: 'header'
    });
    expect(badTimestamp.ok).toBe(false);
  });

  it('escapes quotes and backslashes in realm without percent-encoding it, and strips default ports', () => {
    const signed = signOAuth1({
      method: 'GET',
      url: 'https://api.example.com:443/path',
      consumerKey: 'ck',
      consumerSecret: 'cs',
      signatureMethod: 'HMAC-SHA1',
      realm: 'App "Main" \\ 1',
      timestamp: 1700000000,
      nonce: 'n1',
      placement: 'header'
    });
    const withoutPort = signOAuth1({
      method: 'GET',
      url: 'https://api.example.com/path',
      consumerKey: 'ck',
      consumerSecret: 'cs',
      signatureMethod: 'HMAC-SHA1',
      realm: 'App "Main" \\ 1',
      timestamp: 1700000000,
      nonce: 'n1',
      placement: 'header'
    });
    expect(signed).toEqual(withoutPort);
    expect(signed.ok).toBe(true);
    if (signed.ok && signed.placement === 'header') {
      expect(signed.header.value).toContain('realm="App \\"Main\\" \\\\ 1"');
    }
  });
});
