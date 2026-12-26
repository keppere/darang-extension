import {
  constants,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  verify,
  type KeyObject
} from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signJwt } from './jwt';

const RFC7515_CLAIMS = '{"iss":"joe",\r\n "exp":1300819380,\r\n "http://example.com/is_root":true}';

const RFC7515_A3_JWK = {
  kty: 'EC',
  crv: 'P-256',
  x: 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU',
  y: 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0',
  d: 'jpsQnnGQmL-YBIffH1136cspYG6-0iY7X1fCE9-E9LI'
} as const;

const RFC7515_A4_JWK = {
  kty: 'EC',
  crv: 'P-521',
  x: 'AekpBQ8ST8a8VcfVOTNl353vSrDCLLJXmPk06wTjxrrjcBpXp5EOnYG_NjFZ6OvLFV1jSfS9tsz4qUxcWceqwQGk',
  y: 'ADSmRA43Z1DSNx_RvcLI87cdL07l6jQyyBXMoxVg_l2Th-x3S1WDhjDly79ajL4Kkd0AZMaZmh9ubmf63e3kyMj2',
  d: 'AY5pb7A0UFiB3RELSD64fTLOSV_jazdF7fLYyuTw8lOfRhWg6Y6rUrPAxerEzgdRhajnu0ferB0d53vM9mE15j2C'
} as const;

const RFC8037_A4_JWK = {
  kty: 'OKP',
  crv: 'Ed25519',
  d: 'nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A',
  x: '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo'
} as const;

const rsa2048 = generateKeyPairSync('rsa', { modulusLength: 2048 });
const rsa1024 = generateKeyPairSync('rsa', { modulusLength: 1024 });
const ecP384 = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
const ed448 = generateKeyPairSync('ed448');

const exportPem = (key: KeyObject, type: 'pkcs1' | 'pkcs8' | 'sec1'): string =>
  key.export({ type, format: 'pem' }).toString();

const splitToken = (token: string): [string, string, Buffer] => {
  const [hdr, pay, sig] = token.split('.');
  return [hdr, pay, Buffer.from(sig, 'base64url')];
};

describe('signJwt RFC vectors', () => {
  it('matches RFC 7515 Appendix A.1 (HS256) byte-for-byte', () => {
    const keyBase64 = Buffer.from(
      'AyM1SysPpbyDfgZld3umj1qzKObwVMkoqQ-EstJQLr_T-1qS0gZH75aKtMN3Yj0iPS4hcgUuTwjAzZr1Z9CAow',
      'base64url'
    ).toString('base64');

    const result = signJwt({
      algorithm: 'HS256',
      key: { kind: 'secret', secret: keyBase64, encoding: 'base64' },
      header: '{"typ":"JWT",\r\n "alg":"HS256"}',
      claims: RFC7515_CLAIMS,
      now: 1300819380_000
    });

    expect(result).toEqual({
      ok: true,
      token:
        'eyJ0eXAiOiJKV1QiLA0KICJhbGciOiJIUzI1NiJ9.' +
        'eyJpc3MiOiJqb2UiLA0KICJleHAiOjEzMDA4MTkzODAsDQogImh0dHA6Ly9leGFtcGxlLmNvbS9pc19yb290Ijp0cnVlfQ.' +
        'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
    });
  });

  it('signs RFC 7515 Appendix A.2 header/claims format with RS256 (PKCS#1 and PKCS#8)', () => {
    for (const type of ['pkcs1', 'pkcs8'] as const) {
      const result = signJwt({
        algorithm: 'RS256',
        key: { kind: 'pem', pem: exportPem(rsa2048.privateKey, type) },
        header: '{"alg":"RS256"}',
        claims: RFC7515_CLAIMS,
        now: 1300819380_000
      });
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      const [hdr, pay, sig] = splitToken(result.token);
      expect(hdr).toBe('eyJhbGciOiJSUzI1NiJ9');
      expect(pay).toBe(
        'eyJpc3MiOiJqb2UiLA0KICJleHAiOjEzMDA4MTkzODAsDQogImh0dHA6Ly9leGFtcGxlLmNvbS9pc19yb290Ijp0cnVlfQ'
      );
      expect(verify('sha256', Buffer.from(`${hdr}.${pay}`), rsa2048.publicKey, sig)).toBe(true);
    }
  });

  it('signs RFC 7515 Appendix A.3 (ES256) in 64-byte JOSE r||s format (SEC1 and PKCS#8)', () => {
    const priv = createPrivateKey({ key: RFC7515_A3_JWK, format: 'jwk' });
    const pub = createPublicKey(priv);
    for (const type of ['sec1', 'pkcs8'] as const) {
      const result = signJwt({
        algorithm: 'ES256',
        key: { kind: 'pem', pem: exportPem(priv, type) },
        header: '{"alg":"ES256"}',
        claims: RFC7515_CLAIMS,
        now: 1300819380_000
      });
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      const [hdr, pay, sig] = splitToken(result.token);
      expect(sig.length).toBe(64);
      expect(
        verify('sha256', Buffer.from(`${hdr}.${pay}`), { key: pub, dsaEncoding: 'ieee-p1363' }, sig)
      ).toBe(true);
    }
  });

  it('signs with RFC 7515 Appendix A.4 P-521 key (ES512) in 132-byte JOSE r||s format', () => {
    const priv = createPrivateKey({ key: RFC7515_A4_JWK, format: 'jwk' });
    const pub = createPublicKey(priv);
    const result = signJwt({
      algorithm: 'ES512',
      key: { kind: 'pem', pem: exportPem(priv, 'sec1') },
      header: '{"alg":"ES512"}',
      claims: '{"sub":"rfc7515-a4"}',
      now: 1700000000_000
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [hdr, pay, sig] = splitToken(result.token);
    expect(sig.length).toBe(132);
    expect(
      verify('sha512', Buffer.from(`${hdr}.${pay}`), { key: pub, dsaEncoding: 'ieee-p1363' }, sig)
    ).toBe(true);
  });

  it('signs deterministically with RFC 8037 Appendix A.4 Ed25519 key and verifies', () => {
    const priv = createPrivateKey({ key: RFC8037_A4_JWK, format: 'jwk' });
    const pub = createPublicKey(priv);
    expect(
      verify(
        null,
        Buffer.from('eyJhbGciOiJFZERTQSJ9.RXhhbXBsZSBvZiBFZDI1NTE5IHNpZ25pbmc'),
        pub,
        Buffer.from(
          'hgyY0il_MGCjP0JzlnLWG1PPOt7-09PGcvMg3AIbQR6dWbhijcNR4ki4iylGjg5BhVsPt9g7sVvpAr_MuM0KAg',
          'base64url'
        )
      )
    ).toBe(true);

    const input = {
      algorithm: 'EdDSA',
      key: { kind: 'pem' as const, pem: exportPem(priv, 'pkcs8') },
      header: '{"alg":"EdDSA"}',
      claims: '{"sub":"ed25519"}',
      now: 1700000000_000
    };
    const first = signJwt(input);
    expect(first).toEqual(signJwt(input));
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const [hdr, pay, sig] = splitToken(first.token);
    expect(verify(null, Buffer.from(`${hdr}.${pay}`), pub, sig)).toBe(true);
  });
});

describe('signJwt algorithms and claims handling', () => {
  it('supports HS384, HS512, RS384, RS512, PS256/384/512, ES384, and Ed448', () => {
    for (const alg of ['HS384', 'HS512'] as const) {
      const res = signJwt({
        algorithm: alg,
        key: { kind: 'secret', secret: 'top-secret-key' },
        claims: '{"sub":"1"}',
        now: 1700000000_000
      });
      expect(res.ok).toBe(true);
    }

    const rsaPem = exportPem(rsa2048.privateKey, 'pkcs8');
    for (const [alg, digest] of [
      ['RS384', 'sha384'],
      ['RS512', 'sha512']
    ] as const) {
      const res = signJwt({
        algorithm: alg,
        key: { kind: 'pem', pem: rsaPem },
        claims: '{"sub":"1"}',
        now: 1700000000_000
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        const [h, p, s] = splitToken(res.token);
        expect(verify(digest, Buffer.from(`${h}.${p}`), rsa2048.publicKey, s)).toBe(true);
      }
    }

    for (const [alg, digest] of [
      ['PS256', 'sha256'],
      ['PS384', 'sha384'],
      ['PS512', 'sha512']
    ] as const) {
      const res = signJwt({
        algorithm: alg,
        key: { kind: 'pem', pem: rsaPem },
        claims: '{"sub":"1"}',
        now: 1700000000_000
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        const [h, p, s] = splitToken(res.token);
        const key = {
          key: rsa2048.publicKey,
          padding: constants.RSA_PKCS1_PSS_PADDING,
          saltLength: constants.RSA_PSS_SALTLEN_DIGEST
        };
        expect(verify(digest, Buffer.from(`${h}.${p}`), key, s)).toBe(true);
      }
    }

    const es384 = signJwt({
      algorithm: 'ES384',
      key: { kind: 'pem', pem: exportPem(ecP384.privateKey, 'pkcs8') },
      claims: '{"sub":"1"}',
      now: 1700000000_000
    });
    expect(es384.ok).toBe(true);
    if (es384.ok) {
      const [h, p, s] = splitToken(es384.token);
      expect(s.length).toBe(96);
      expect(
        verify(
          'sha384',
          Buffer.from(`${h}.${p}`),
          { key: ecP384.publicKey, dsaEncoding: 'ieee-p1363' },
          s
        )
      ).toBe(true);
    }

    const ed448Res = signJwt({
      algorithm: 'EdDSA',
      key: { kind: 'pem', pem: exportPem(ed448.privateKey, 'pkcs8') },
      claims: '{"sub":"1"}',
      now: 1700000000_000
    });
    expect(ed448Res.ok).toBe(true);
    if (ed448Res.ok) {
      const [h, p, s] = splitToken(ed448Res.token);
      expect(verify(null, Buffer.from(`${h}.${p}`), ed448.publicKey, s)).toBe(true);
    }
  });

  it('adds iat and exp only when requested and not already present', () => {
    const decodeClaims = (token: string): unknown =>
      JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));

    const plain = signJwt({
      algorithm: 'HS256',
      key: { kind: 'secret', secret: 's' },
      claims: '{"sub":"alice"}',
      now: 1700000000_500
    });
    expect(plain.ok && decodeClaims(plain.token)).toEqual({ sub: 'alice' });

    const added = signJwt({
      algorithm: 'HS256',
      key: { kind: 'secret', secret: 's' },
      claims: '{"sub":"alice"}',
      now: 1700000000_500,
      includeIat: true,
      expiresInSeconds: 300
    });
    expect(added.ok && decodeClaims(added.token)).toEqual({
      sub: 'alice',
      iat: 1700000000,
      exp: 1700000300
    });

    const preserved = signJwt({
      algorithm: 'HS256',
      key: { kind: 'secret', secret: 's' },
      claims: '{"sub":"alice","iat":100,"exp":200}',
      now: 1700000000_500,
      includeIat: true,
      expiresInSeconds: 300
    });
    expect(preserved.ok && decodeClaims(preserved.token)).toEqual({
      sub: 'alice',
      iat: 100,
      exp: 200
    });
  });
});

describe('signJwt refusals and secret safety', () => {
  it('refuses none, empty secrets, bad base64, non-object claims/header, and mismatched alg', () => {
    const secretVal = 'SUPER_SECRET_MARKER_XYZ';
    const noneRes = signJwt({
      algorithm: 'none',
      key: { kind: 'secret', secret: secretVal },
      claims: '{}',
      now: 0
    });
    expect(noneRes.ok).toBe(false);
    if (!noneRes.ok) {
      expect(noneRes.message).toContain('"none"');
      expect(noneRes.message).not.toContain(secretVal);
    }

    expect(
      signJwt({ algorithm: 'HS256', key: { kind: 'secret', secret: '' }, claims: '{}', now: 0 }).ok
    ).toBe(false);

    const badB64 = signJwt({
      algorithm: 'HS256',
      key: { kind: 'secret', secret: 'not!valid!base64', encoding: 'base64' },
      claims: '{}',
      now: 0
    });
    expect(badB64.ok).toBe(false);
    if (!badB64.ok) expect(badB64.message).not.toContain('not!valid!base64');

    expect(
      signJwt({ algorithm: 'HS256', key: { kind: 'secret', secret: 's' }, claims: '[1,2]', now: 0 })
        .ok
    ).toBe(false);

    expect(
      signJwt({
        algorithm: 'HS256',
        key: { kind: 'secret', secret: 's' },
        header: '{"alg":"RS256"}',
        claims: '{}',
        now: 0
      }).ok
    ).toBe(false);
  });

  it('refuses wrong key types, wrong curves, RSA < 2048 bits, and encrypted PEMs without leaking keys', () => {
    const rsa1024Pem = exportPem(rsa1024.privateKey, 'pkcs8');
    const rsa2048Pem = exportPem(rsa2048.privateKey, 'pkcs8');
    const p384Pem = exportPem(ecP384.privateKey, 'pkcs8');
    const encryptedPkcs8 = rsa2048.privateKey
      .export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'pw' })
      .toString();
    const encryptedPkcs1 = rsa2048.privateKey
      .export({ type: 'pkcs1', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'pw' })
      .toString();

    const smallRsa = signJwt({
      algorithm: 'RS256',
      key: { kind: 'pem', pem: rsa1024Pem },
      claims: '{}',
      now: 0
    });
    expect(smallRsa.ok).toBe(false);
    if (!smallRsa.ok) {
      expect(smallRsa.message).toContain('2048');
      expect(smallRsa.message).not.toContain(rsa1024Pem.slice(30, 50));
    }

    expect(
      signJwt({ algorithm: 'PS256', key: { kind: 'pem', pem: rsa1024Pem }, claims: '{}', now: 0 })
        .ok
    ).toBe(false);

    const wrongCurve = signJwt({
      algorithm: 'ES256',
      key: { kind: 'pem', pem: p384Pem },
      claims: '{}',
      now: 0
    });
    expect(wrongCurve.ok).toBe(false);
    if (!wrongCurve.ok) expect(wrongCurve.message).toContain('P-256');

    expect(
      signJwt({ algorithm: 'EdDSA', key: { kind: 'pem', pem: rsa2048Pem }, claims: '{}', now: 0 })
        .ok
    ).toBe(false);

    for (const encPem of [encryptedPkcs8, encryptedPkcs1]) {
      const enc = signJwt({
        algorithm: 'RS256',
        key: { kind: 'pem', pem: encPem },
        claims: '{}',
        now: 0
      });
      expect(enc.ok).toBe(false);
      if (!enc.ok) expect(enc.message).toContain('Encrypted');
    }

    expect(
      signJwt({ algorithm: 'HS256', key: { kind: 'pem', pem: rsa2048Pem }, claims: '{}', now: 0 })
        .ok
    ).toBe(false);

    expect(
      signJwt({
        algorithm: 'RS256',
        key: { kind: 'secret', secret: 'not-a-pem' },
        claims: '{}',
        now: 0
      }).ok
    ).toBe(false);
  });
});

describe('signJwt and what the user wrote', () => {
  const payloadOf = (claims: string, header?: string): string[] => {
    const signed = signJwt({
      algorithm: 'HS256',
      key: { kind: 'secret', secret: 'c2VjcmV0-_', encoding: 'base64' },
      claims,
      header,
      now: 1_700_000_000_000,
      includeIat: true,
      expiresInSeconds: 60
    });
    if (!signed.ok) throw new Error(signed.message);
    return signed.token
      .split('.')
      .slice(0, 2)
      .map(part => Buffer.from(part, 'base64url').toString());
  };

  it('adds claims without writing the others again, so that a long number keeps its digits', () => {
    expect(payloadOf('{ "sub": 12345678901234567890 }')[1]).toBe(
      '{ "sub": 12345678901234567890,"iat":1700000000,"exp":1700000060}'
    );
    expect(payloadOf(' { } ')[1]).toBe('{"iat":1700000000,"exp":1700000060}');
  });

  it('adds the algorithm to a header that lacks it', () => {
    expect(payloadOf('{}', '{"kid":"k1"}')[0]).toBe('{"kid":"k1","alg":"HS256","typ":"JWT"}');
  });
});
