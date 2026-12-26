import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signAws } from './awsSignatureV4';
import type { SignedHeader } from './common';

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const IAM_NOW = Date.UTC(2015, 7, 30, 12, 36, 0);
const S3_NOW = Date.UTC(2013, 4, 24, 0, 0, 0);

const TEST_CREDS = {
  accessKeyId: 'AKIDEXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
  region: 'us-east-1',
  service: 'service',
  now: IAM_NOW
};

const S3_CREDS = {
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  region: 'us-east-1',
  service: 's3',
  now: S3_NOW
};

const headerOf = (headers: readonly SignedHeader[], name: string): string | undefined =>
  headers.find(header => header.name.toLowerCase() === name.toLowerCase())?.value;

describe('signAws published AWS vectors', () => {
  it('matches the published IAM ListUsers example (20150830T123600Z, us-east-1)', () => {
    const result = signAws({
      method: 'GET',
      url: 'https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08',
      headers: [
        { name: 'Content-Type', value: 'application/x-www-form-urlencoded; charset=utf-8' }
      ],
      payloadHash: EMPTY_SHA256,
      accessKeyId: 'AKIDEXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
      region: 'us-east-1',
      service: 'iam',
      now: IAM_NOW
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(headerOf(result.headers, 'x-amz-date')).toBe('20150830T123600Z');
    expect(headerOf(result.headers, 'x-amz-content-sha256')).toBeUndefined();
    expect(headerOf(result.headers, 'authorization')).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request, ' +
        'SignedHeaders=content-type;host;x-amz-date, ' +
        'Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7'
    );
  });

  it('matches all four published S3 documentation examples', () => {
    // 1. GET Object
    const getObj = signAws({
      ...S3_CREDS,
      method: 'GET',
      url: 'https://examplebucket.s3.amazonaws.com/test.txt',
      headers: [{ name: 'Range', value: 'bytes=0-9' }],
      payloadHash: EMPTY_SHA256
    });
    expect(getObj.ok).toBe(true);
    if (getObj.ok) {
      expect(headerOf(getObj.headers, 'x-amz-content-sha256')).toBe(EMPTY_SHA256);
      expect(headerOf(getObj.headers, 'authorization')).toBe(
        'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, ' +
          'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, ' +
          'Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41'
      );
    }

    // 2. PUT Object
    const putPayloadHash = createHash('sha256')
      .update('Welcome to Amazon S3.', 'utf8')
      .digest('hex');
    const putObj = signAws({
      ...S3_CREDS,
      method: 'PUT',
      url: 'https://examplebucket.s3.amazonaws.com/test$file.text',
      headers: [
        { name: 'Date', value: 'Fri, 24 May 2013 00:00:00 GMT' },
        { name: 'x-amz-storage-class', value: 'REDUCED_REDUNDANCY' }
      ],
      payloadHash: putPayloadHash
    });
    expect(putObj.ok).toBe(true);
    if (putObj.ok) {
      expect(headerOf(putObj.headers, 'authorization')).toBe(
        'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, ' +
          'SignedHeaders=date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class, ' +
          'Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd'
      );
    }

    // 3. GET Bucket Lifecycle
    const lifecycle = signAws({
      ...S3_CREDS,
      method: 'GET',
      url: 'https://examplebucket.s3.amazonaws.com/?lifecycle',
      headers: [],
      payloadHash: EMPTY_SHA256
    });
    expect(lifecycle.ok).toBe(true);
    if (lifecycle.ok) {
      expect(headerOf(lifecycle.headers, 'authorization')).toBe(
        'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, ' +
          'SignedHeaders=host;x-amz-content-sha256;x-amz-date, ' +
          'Signature=fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543'
      );
    }

    // 4. GET Bucket (List Objects)
    const listObjects = signAws({
      ...S3_CREDS,
      method: 'GET',
      url: 'https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J',
      headers: [],
      payloadHash: EMPTY_SHA256
    });
    expect(listObjects.ok).toBe(true);
    if (listObjects.ok) {
      expect(headerOf(listObjects.headers, 'authorization')).toBe(
        'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, ' +
          'SignedHeaders=host;x-amz-content-sha256;x-amz-date, ' +
          'Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7'
      );
    }
  });

  it('matches AWS SigV4 test suite cases (get-vanilla, query order, form POST, header trim, normalize-path)', () => {
    // get-vanilla
    const vanilla = signAws({
      ...TEST_CREDS,
      method: 'GET',
      url: 'https://example.amazonaws.com/',
      headers: [],
      payloadHash: EMPTY_SHA256
    });
    expect(vanilla.ok).toBe(true);
    if (vanilla.ok) {
      expect(headerOf(vanilla.headers, 'authorization')).toBe(
        'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, ' +
          'SignedHeaders=host;x-amz-date, ' +
          'Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31'
      );
    }

    // get-vanilla-query-order-key-case
    const queryOrder = signAws({
      ...TEST_CREDS,
      method: 'GET',
      url: 'https://example.amazonaws.com/?Param2=value2&Param1=value1',
      headers: [],
      payloadHash: EMPTY_SHA256
    });
    expect(queryOrder.ok).toBe(true);
    if (queryOrder.ok) {
      expect(headerOf(queryOrder.headers, 'authorization')).toBe(
        'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, ' +
          'SignedHeaders=host;x-amz-date, ' +
          'Signature=b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500'
      );
    }

    // post-x-www-form-urlencoded
    const formPost = signAws({
      ...TEST_CREDS,
      method: 'POST',
      url: 'https://example.amazonaws.com/',
      headers: [{ name: 'Content-Type', value: 'application/x-www-form-urlencoded' }],
      payloadHash: createHash('sha256').update('Param1=value1', 'utf8').digest('hex')
    });
    expect(formPost.ok).toBe(true);
    if (formPost.ok) {
      expect(headerOf(formPost.headers, 'authorization')).toBe(
        'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, ' +
          'SignedHeaders=content-type;host;x-amz-date, ' +
          'Signature=ff11897932ad3f4e8b18135d722051e5ac45fc38421b1da7b9d196a0fe09473a'
      );
    }

    // get-header-value-trim
    const headerTrim = signAws({
      ...TEST_CREDS,
      method: 'GET',
      url: 'https://example.amazonaws.com/',
      headers: [
        { name: 'My-Header1', value: '    value1' },
        { name: 'My-Header2', value: '        "a   b   c"' }
      ],
      payloadHash: EMPTY_SHA256
    });
    expect(headerTrim.ok).toBe(true);
    if (headerTrim.ok) {
      expect(headerOf(headerTrim.headers, 'authorization')).toBe(
        'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, ' +
          'SignedHeaders=host;my-header1;my-header2;x-amz-date, ' +
          'Signature=acc3ed3afb60bb290fc8d2dd0098b9911fcaa05412b367055dee359757a9c736'
      );
    }

    // normalize-path: /example1/example2/../.. resolves to / and matches get-vanilla exactly
    const relativeRoot = signAws({
      ...TEST_CREDS,
      method: 'GET',
      url: 'https://example.amazonaws.com/example1/example2/../..',
      headers: [],
      payloadHash: EMPTY_SHA256
    });
    expect(relativeRoot).toEqual(vanilla);

    // normalize-path: redundant slashes and /./ resolve to /
    const redundantSlashes = signAws({
      ...TEST_CREDS,
      method: 'GET',
      url: 'https://example.amazonaws.com//./',
      headers: [],
      payloadHash: EMPTY_SHA256
    });
    expect(redundantSlashes.ok && redundantSlashes.headers).toEqual(vanilla.ok && vanilla.headers);

    // Double-encoding for non-S3: raw space and %20 produce identical signatures (encoded as %2520)
    const spaceRaw = signAws({
      ...TEST_CREDS,
      method: 'GET',
      url: 'https://example.amazonaws.com/example space/',
      headers: [],
      payloadHash: EMPTY_SHA256
    });
    const spaceEncoded = signAws({
      ...TEST_CREDS,
      method: 'GET',
      url: 'https://example.amazonaws.com/example%20space/',
      headers: [],
      payloadHash: EMPTY_SHA256
    });
    expect(spaceRaw).toEqual(spaceEncoded);
  });
});

describe('signAws edge cases and input validation', () => {
  it('signs the path as the engine sends it: dot segments resolved, for s3 as for the others', () => {
    for (const creds of [S3_CREDS, TEST_CREDS]) {
      const sign = (path: string) =>
        signAws({
          ...creds,
          method: 'GET',
          url: `https://example.amazonaws.com${path}`,
          headers: [],
          payloadHash: EMPTY_SHA256
        });
      expect(sign('/a/../b')).toEqual(sign('/b'));
    }
  });

  it('gives the address with everything encoded that signers and servers read in different ways', () => {
    const urlFor = (tail: string): string | undefined => {
      const signed = signAws({
        ...TEST_CREDS,
        method: 'GET',
        url: `https://example.amazonaws.com:8443${tail}`,
        headers: [],
        payloadHash: EMPTY_SHA256
      });
      return signed.ok ? signed.url : signed.message;
    };
    expect(urlFor("/a(b)/it's:%7ex/%ff%2f?x=1+2&y=%2b&z&k=a=b")).toBe(
      'https://example.amazonaws.com:8443/a%28b%29/it%27s%3A~x/%FF%2F?x=1%202&y=%2B&z=&k=a%3Db'
    );
    expect(urlFor('/plain')).toBe('https://example.amazonaws.com:8443/plain');
  });

  it('does not sign headers that a proxy may change', () => {
    const sign = (headers: { name: string; value: string }[]) =>
      signAws({
        ...TEST_CREDS,
        method: 'GET',
        url: 'https://example.amazonaws.com/',
        headers,
        payloadHash: EMPTY_SHA256
      });
    expect(
      sign([
        { name: 'User-Agent', value: 'x' },
        { name: 'Connection', value: 'close' }
      ])
    ).toEqual(sign([]));
  });

  it('handles repeated headers, non-default ports, session tokens, UNSIGNED-PAYLOAD, and replaces existing signatures', () => {
    const first = signAws({
      ...TEST_CREDS,
      method: 'GET',
      url: 'https://example.amazonaws.com:8443/?a=2&a=1&=empty',
      headers: [
        { name: 'X-Dup', value: ' first ' },
        { name: 'x-dup', value: 'second' }
      ],
      payloadHash: 'UNSIGNED-PAYLOAD',
      sessionToken: 'tok-123'
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(headerOf(first.headers, 'x-amz-security-token')).toBe('tok-123');
    expect(headerOf(first.headers, 'x-amz-content-sha256')).toBe('UNSIGNED-PAYLOAD');
    expect(headerOf(first.headers, 'authorization')).toContain(
      'SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-security-token;x-dup'
    );

    // Re-signing with an existing stale Authorization and X-Amz-Date produces the exact same signature.
    const replaced = signAws({
      ...TEST_CREDS,
      method: 'GET',
      url: 'https://example.amazonaws.com:8443/?a=2&a=1&=empty',
      headers: [
        { name: 'Authorization', value: 'AWS4-HMAC-SHA256 stale' },
        { name: 'X-Amz-Date', value: '19990101T000000Z' },
        { name: 'X-Dup', value: ' first ' },
        { name: 'x-dup', value: 'second' }
      ],
      payloadHash: 'UNSIGNED-PAYLOAD',
      sessionToken: 'tok-123'
    });
    expect(replaced).toEqual(first);

    // Default port 443 produces the same signature as omitting the port.
    const defaultPort = signAws({
      ...TEST_CREDS,
      method: 'GET',
      url: 'https://example.amazonaws.com:443/',
      headers: [],
      payloadHash: EMPTY_SHA256
    });
    const omittedPort = signAws({
      ...TEST_CREDS,
      method: 'GET',
      url: 'https://example.amazonaws.com/',
      headers: [],
      payloadHash: EMPTY_SHA256
    });
    expect(defaultPort).toEqual(omittedPort);
  });

  it('refuses control characters, scope delimiter injection, and invalid payload hashes', () => {
    const badHeader = signAws({
      ...TEST_CREDS,
      method: 'GET',
      url: 'https://example.amazonaws.com/',
      headers: [{ name: 'X-Test', value: 'val\r\nInjected: yes' }],
      payloadHash: EMPTY_SHA256
    });
    expect(badHeader.ok).toBe(false);

    const badRegion = signAws({
      ...TEST_CREDS,
      region: 'us-east-1/evil',
      method: 'GET',
      url: 'https://example.amazonaws.com/',
      headers: [],
      payloadHash: EMPTY_SHA256
    });
    expect(badRegion.ok).toBe(false);

    const badSession = signAws({
      ...TEST_CREDS,
      sessionToken: 'tok\nline',
      method: 'GET',
      url: 'https://example.amazonaws.com/',
      headers: [],
      payloadHash: EMPTY_SHA256
    });
    expect(badSession.ok).toBe(false);

    const badPayload = signAws({
      ...TEST_CREDS,
      method: 'GET',
      url: 'https://example.amazonaws.com/',
      headers: [],
      payloadHash: 'not-a-sha256'
    });
    expect(badPayload.ok).toBe(false);
  });
});
