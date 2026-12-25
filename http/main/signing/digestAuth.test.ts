import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { answerDigest, readDigestChallenge } from './digestAuth';

const hashHex = (alg: 'md5' | 'sha256' | 'sha512-256', text: string): string =>
  createHash(alg).update(text, 'utf8').digest('hex');

describe('digestAuth RFC vectors', () => {
  it('matches RFC 7616 §3.9.1 (selects SHA-256 over MD5 and matches both published digests)', () => {
    const sha256Header =
      'Digest realm="http-auth@example.org", qop="auth, auth-int", algorithm=SHA-256, ' +
      'nonce="7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v", ' +
      'opaque="FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS"';
    const md5Header =
      'Digest realm="http-auth@example.org", qop="auth, auth-int", algorithm=MD5, ' +
      'nonce="7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v", ' +
      'opaque="FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS"';

    const picked = readDigestChallenge([md5Header, sha256Header]);
    expect(picked.ok).toBe(true);
    if (!picked.ok) return;
    expect(picked.challenge.algorithm).toBe('SHA-256');
    expect(picked.challenge.qop).toBe('auth');

    const sha256Answer = answerDigest({
      challenge: picked.challenge,
      username: 'Mufasa',
      password: 'Circle of Life',
      method: 'GET',
      uri: '/dir/index.html',
      cnonce: 'f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ',
      nonceCount: 1
    });
    expect(sha256Answer.ok).toBe(true);
    if (sha256Answer.ok) {
      expect(sha256Answer.header.value).toContain(
        'response="753927fa0e85d155564e2e272a28d1802ca10daf4496794697cf8db5856cb6c1"'
      );
      expect(sha256Answer.header.value).toContain('algorithm=SHA-256');
      expect(sha256Answer.header.value).toContain('nc=00000001');
      expect(sha256Answer.header.value).toContain('qop=auth');
    }

    const md5Challenge = readDigestChallenge([md5Header]);
    expect(md5Challenge.ok).toBe(true);
    if (!md5Challenge.ok) return;
    const md5Answer = answerDigest({
      challenge: md5Challenge.challenge,
      username: 'Mufasa',
      password: 'Circle of Life',
      method: 'GET',
      uri: '/dir/index.html',
      cnonce: 'f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ',
      nonceCount: 1
    });
    expect(md5Answer.ok).toBe(true);
    if (md5Answer.ok) {
      expect(md5Answer.header.value).toContain('response="8ca523f5e9506fed4657c9700eebdbec"');
    }
  });

  it('matches RFC 7616 §3.9.2 UTF-8 username*, userhash, and SHA-512-256', () => {
    const withUserhash = readDigestChallenge([
      'Digest realm="api@example.org", qop="auth", algorithm=SHA-512-256, ' +
        'nonce="5TsQWLVdgBuz...", opaque="HRPCssKJSmg...", charset=UTF-8, userhash=true'
    ]);
    expect(withUserhash.ok).toBe(true);
    if (!withUserhash.ok) return;
    expect(withUserhash.challenge.algorithm).toBe('SHA-512-256');
    expect(withUserhash.challenge.charset).toBe('UTF-8');
    expect(withUserhash.challenge.userhash).toBe(true);

    const hashedAnswer = answerDigest({
      challenge: withUserhash.challenge,
      username: 'Jäsøn Doe',
      password: 'Secret, or not?',
      method: 'GET',
      uri: '/doe.json',
      cnonce: 'NTg6RKcb9boU...',
      nonceCount: 1
    });
    expect(hashedAnswer.ok).toBe(true);
    if (hashedAnswer.ok) {
      expect(hashedAnswer.header.value).toContain(
        'username="793263caabb707a56211940d90411ea4a575adeccb7e360aeb624ed06ece9b0b"'
      );
      expect(hashedAnswer.header.value).toContain('userhash=true');
      expect(hashedAnswer.header.value).not.toContain('username*=');
    }

    const withoutUserhash = readDigestChallenge([
      'Digest realm="api@example.org", qop="auth", algorithm=SHA-512-256, ' +
        'nonce="5TsQWLVdgBuz...", charset=UTF-8'
    ]);
    expect(withoutUserhash.ok).toBe(true);
    if (!withoutUserhash.ok) return;
    const utf8Answer = answerDigest({
      challenge: withoutUserhash.challenge,
      username: 'Jäsøn Doe',
      password: 'Secret, or not?',
      method: 'GET',
      uri: '/doe.json',
      cnonce: 'NTg6RKcb9boU...',
      nonceCount: 1
    });
    expect(utf8Answer.ok).toBe(true);
    if (utf8Answer.ok) {
      expect(utf8Answer.header.value).toContain("username*=UTF-8''J%C3%A4s%C3%B8n%20Doe");
      expect(utf8Answer.header.value).not.toContain('userhash=');
    }
  });

  it('matches RFC 2617 §3.5 MD5 vector', () => {
    const parsed = readDigestChallenge([
      'Digest realm="testrealm@host.com", qop="auth,auth-int", ' +
        'nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"'
    ]);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.challenge.algorithm).toBe('MD5');

    const answered = answerDigest({
      challenge: parsed.challenge,
      username: 'Mufasa',
      password: 'Circle Of Life',
      method: 'GET',
      uri: '/dir/index.html',
      cnonce: '0a4f113b',
      nonceCount: 1
    });
    expect(answered.ok).toBe(true);
    if (answered.ok) {
      expect(answered.header.value).toContain('response="6629fae49393a05397450978507c4ef1"');
    }
  });
});

describe('digestAuth selection, modes, escaping, and validation', () => {
  it('picks strongest known algorithm across mixed headers, skips unknown algorithms, and reports stale', () => {
    const result = readDigestChallenge([
      'Basic realm="legacy", Bearer mF_9.B5f-4.1JqM, ' +
        'Digest realm="r", nonce="n1", algorithm=UNKNOWN-HASH, qop="auth", ' +
        'Digest realm="r", nonce="n2", algorithm=MD5, qop="auth", ' +
        'Digest realm="r", nonce="n3", algorithm=SHA-512-256-sess, qop="auth-int, auth", stale=true'
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.challenge.algorithm).toBe('SHA-512-256-sess');
    expect(result.challenge.nonce).toBe('n3');
    expect(result.challenge.qop).toBe('auth');
    expect(result.challenge.stale).toBe(true);
  });

  it('supports -sess algorithms, auth-int (only when auth is absent), and RFC 2069 (no qop)', () => {
    // auth-int with SHA-256-sess
    const authIntChallenge = readDigestChallenge([
      'Digest realm="r", nonce="n1", algorithm=SHA-256-sess, qop="auth-int"'
    ]);
    expect(authIntChallenge.ok).toBe(true);
    if (!authIntChallenge.ok) return;
    expect(authIntChallenge.challenge.qop).toBe('auth-int');

    const missingBody = answerDigest({
      challenge: authIntChallenge.challenge,
      username: 'u',
      password: 'p',
      method: 'POST',
      uri: '/items',
      cnonce: 'cn1',
      nonceCount: 2
    });
    expect(missingBody.ok).toBe(false);

    const bodyHash = hashHex('sha256', '{"a":1}');
    const authInt = answerDigest({
      challenge: authIntChallenge.challenge,
      username: 'u',
      password: 'p',
      method: 'POST',
      uri: '/items',
      bodyHash,
      cnonce: 'cn1',
      nonceCount: 2
    });
    expect(authInt.ok).toBe(true);
    if (authInt.ok) {
      const ha1 = hashHex('sha256', `${hashHex('sha256', 'u:r:p')}:n1:cn1`);
      const ha2 = hashHex('sha256', `POST:/items:${bodyHash}`);
      const expected = hashHex('sha256', `${ha1}:n1:00000002:cn1:auth-int:${ha2}`);
      expect(authInt.header.value).toContain(`response="${expected}"`);
      expect(authInt.header.value).toContain('qop=auth-int');
      expect(authInt.header.value).toContain('nc=00000002');
    }

    // RFC 2069 (no qop)
    const legacy = readDigestChallenge(['Digest realm="r", nonce="n1"']);
    expect(legacy.ok).toBe(true);
    if (!legacy.ok) return;
    expect(legacy.challenge.qop).toBeUndefined();

    const legacyAnswer = answerDigest({
      challenge: legacy.challenge,
      username: 'u',
      password: 'p',
      method: 'GET',
      uri: '/legacy',
      cnonce: '',
      nonceCount: 0
    });
    expect(legacyAnswer.ok).toBe(true);
    if (legacyAnswer.ok) {
      const expected = hashHex(
        'md5',
        `${hashHex('md5', 'u:r:p')}:n1:${hashHex('md5', 'GET:/legacy')}`
      );
      expect(legacyAnswer.header.value).toContain(`response="${expected}"`);
      expect(legacyAnswer.header.value).not.toContain('qop=');
      expect(legacyAnswer.header.value).not.toContain('nc=');
      expect(legacyAnswer.header.value).not.toContain('cnonce=');
    }
  });

  it('escapes quotes and backslashes in usernames and realms and refuses control characters', () => {
    const parsed = readDigestChallenge([
      'Digest realm="corp \\"prod\\" \\\\ realm", nonce="n1", qop="auth"'
    ]);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.challenge.realm).toBe('corp "prod" \\ realm');

    const answered = answerDigest({
      challenge: parsed.challenge,
      username: 'CORP\\alice"1',
      password: 'pw',
      method: 'GET',
      uri: '/',
      cnonce: 'c1',
      nonceCount: 1
    });
    expect(answered.ok).toBe(true);
    if (answered.ok) {
      expect(answered.header.value).toContain('username="CORP\\\\alice\\"1"');
      expect(answered.header.value).toContain('realm="corp \\"prod\\" \\\\ realm"');
    }

    const badUser = answerDigest({
      challenge: parsed.challenge,
      username: 'alice\r\nInjected: 1',
      password: 'pw',
      method: 'GET',
      uri: '/',
      cnonce: 'c1',
      nonceCount: 1
    });
    expect(badUser.ok).toBe(false);

    const badUri = answerDigest({
      challenge: parsed.challenge,
      username: 'alice',
      password: 'pw',
      method: 'GET',
      uri: '/path\nbreak',
      cnonce: 'c1',
      nonceCount: 1
    });
    expect(badUri.ok).toBe(false);
  });

  it('handles 100 KB hostile WWW-Authenticate headers in under 100 ms', () => {
    const junk = ',"\\,'.repeat(25_000);
    const start = performance.now();
    const res = readDigestChallenge([junk]);
    const elapsed = performance.now() - start;

    expect(elapsed).toBeLessThan(100);
    expect(res.ok).toBe(false);
  });
});

describe('Digest challenges a hostile server may send', () => {
  it('skips an algorithm named like a member of every object', () => {
    for (const algorithm of ['constructor', '__proto__', 'toString']) {
      const challenge = `Digest realm="r", nonce="n", algorithm=${algorithm}`;
      expect(readDigestChallenge([challenge]).ok).toBe(false);
      const both = readDigestChallenge([
        `${challenge}, Digest realm="r", nonce="n", algorithm=MD5`
      ]);
      expect(both.ok && both.challenge.algorithm).toBe('MD5');
    }
  });

  it('signs the method as it is sent', () => {
    const read = readDigestChallenge(['Digest realm="r", nonce="n"']);
    if (!read.ok) throw new Error(read.message);
    const answer = (method: string) =>
      answerDigest({
        challenge: read.challenge,
        username: 'u',
        password: 'p',
        method,
        uri: '/',
        cnonce: 'c',
        nonceCount: 1
      });
    expect(answer('patch')).not.toEqual(answer('PATCH'));
  });
});
