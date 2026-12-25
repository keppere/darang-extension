import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  decodePercentUtf8,
  encodeRfc3986,
  escapeQuotedString,
  hasControlChars,
  isSafeHeaderText,
  isValidHeaderName,
  parseAuthChallenges,
  parsePemPrivateKey
} from './common';

describe('common signing helpers', () => {
  it('percent-encodes according to RFC 3986 unreserved rules', () => {
    expect(encodeRfc3986('AZaz09-._~')).toBe('AZaz09-._~');
    expect(encodeRfc3986("hello world!*'();:@&=+$,/?#[]")).toBe(
      'hello%20world%21%2A%27%28%29%3B%3A%40%26%3D%2B%24%2C%2F%3F%23%5B%5D'
    );
    expect(encodeRfc3986('Jäsøn')).toBe('J%C3%A4s%C3%B8n');
  });

  it('decodes percent-encoded UTF-8 safely without throwing on malformed sequences', () => {
    expect(decodePercentUtf8('J%C3%A4s%C3%B8n%20Doe')).toBe('Jäsøn Doe');
    expect(decodePercentUtf8('a+b%20c', false)).toBe('a+b c');
    expect(decodePercentUtf8('a+b%20c', true)).toBe('a b c');
    expect(decodePercentUtf8('100%25+%ZZ+%2')).toBe('100%+%ZZ+%2');
  });

  it('validates header names, values, and quoted-string escaping', () => {
    expect(isValidHeaderName('X-Amz-Date')).toBe(true);
    expect(isValidHeaderName('Bad Header')).toBe(false);
    expect(isValidHeaderName('Bad:Header')).toBe(false);
    expect(hasControlChars('ok value')).toBe(false);
    expect(hasControlChars('line\r\nbreak')).toBe(true);
    expect(hasControlChars('null\x00byte')).toBe(true);
    expect(isSafeHeaderText('normal value')).toBe(true);
    expect(isSafeHeaderText('has\nnewline')).toBe(false);
    expect(escapeQuotedString('a"b\\c')).toBe('a\\"b\\\\c');
  });

  it('parses unencrypted PEM keys and refuses encrypted or public keys', () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pkcs8 = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const encrypted = privateKey
      .export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'pass' })
      .toString();
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

    expect(parsePemPrivateKey(pkcs8).ok).toBe(true);
    // As a field of one line and as JSON have it.
    expect(parsePemPrivateKey(pkcs8.replaceAll('\n', '')).ok).toBe(true);
    expect(parsePemPrivateKey(pkcs8.replaceAll('\n', '\\n')).ok).toBe(true);
    expect(parsePemPrivateKey(pkcs8.replaceAll('\n', '\\r\\n')).ok).toBe(true);

    const encResult = parsePemPrivateKey(encrypted);
    expect(encResult.ok).toBe(false);
    if (!encResult.ok) expect(encResult.message).toContain('Encrypted');

    const pubResult = parsePemPrivateKey(pubPem);
    expect(pubResult.ok).toBe(false);
    if (!pubResult.ok) expect(pubResult.message).toContain('private');
  });
});

describe('parseAuthChallenges', () => {
  it('parses mixed Basic, Bearer token68, parameterless, and multiple Digest challenges', () => {
    const header = [
      'Basic realm="a, b",',
      'Bearer mF_9.B5f-4.1JqM==,',
      'Negotiate,',
      'Digest realm="quoted \\"comma, here\\" \\\\ end", qop="auth, auth-int", algorithm=SHA-256, nonce="abc/123",',
      'Digest realm="fallback", algorithm=MD5, nonce="def"'
    ].join(' ');

    const challenges = parseAuthChallenges([header]);
    expect(challenges).toHaveLength(5);

    expect(challenges[0].scheme).toBe('basic');
    expect(challenges[0].params.get('realm')).toBe('a, b');

    expect(challenges[1].scheme).toBe('bearer');
    expect(challenges[1].token68).toBe('mF_9.B5f-4.1JqM==');

    expect(challenges[2].scheme).toBe('negotiate');
    expect(challenges[2].params.size).toBe(0);

    expect(challenges[3].scheme).toBe('digest');
    expect(challenges[3].params.get('realm')).toBe('quoted "comma, here" \\ end');
    expect(challenges[3].params.get('qop')).toBe('auth, auth-int');
    expect(challenges[3].params.get('algorithm')).toBe('SHA-256');
    expect(challenges[3].params.get('nonce')).toBe('abc/123');

    expect(challenges[4].scheme).toBe('digest');
    expect(challenges[4].params.get('realm')).toBe('fallback');
    expect(challenges[4].params.get('algorithm')).toBe('MD5');
  });

  it('handles BWS around equals signs, extra commas, and multiple header values', () => {
    const challenges = parseAuthChallenges([
      ', , Bearer realm = "api" , error = "invalid_token"',
      'Digest realm="r", nonce="n"'
    ]);
    expect(challenges).toHaveLength(2);
    expect(challenges[0].scheme).toBe('bearer');
    expect(challenges[0].params.get('realm')).toBe('api');
    expect(challenges[0].params.get('error')).toBe('invalid_token');
    expect(challenges[1].scheme).toBe('digest');
    expect(challenges[1].params.get('nonce')).toBe('n');
  });

  it('handles 100 KB of hostile commas, quotes, and backslashes in linear time', () => {
    const hostile = ',"\\,'.repeat(25_000);
    const trailing = `Digest realm="ok", nonce="n", ${hostile}`;
    const start = performance.now();
    const challenges = parseAuthChallenges([hostile, trailing]);
    const elapsed = performance.now() - start;

    expect(elapsed).toBeLessThan(2000);
    expect(challenges.some(c => c.scheme === 'digest' && c.params.get('nonce') === 'n')).toBe(true);
  });
});
