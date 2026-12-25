import { describe, expect, it } from 'vitest';
import { createSecretFinder, maskSecrets } from './secretFinder';

const mask = (text: string, ...values: string[]): string =>
  maskSecrets(text, createSecretFinder(values.map((value, i) => ({ name: `s${i}`, value }))));

describe('finding secrets in text we did not build', () => {
  const secret = 'p@ss/wörd +"1\\';

  it.each([
    ['raw', secret],
    ['percent-encoded', encodeURIComponent(secret)],
    ['percent-encoded in lower case', encodeURIComponent(secret).toLowerCase()],
    ['percent-encoded twice', encodeURIComponent(encodeURIComponent(secret))],
    ['form-encoded', new URLSearchParams({ a: secret }).toString().slice(2)],
    ['in JSON', JSON.stringify(secret).slice(1, -1)],
    ['in JSON, ASCII only', JSON.stringify(secret).slice(1, -1).replace('ö', '\\u00F6')],
    ['Base64', Buffer.from(secret).toString('base64')],
    ['Base64 for URLs', Buffer.from(secret).toString('base64url')]
  ])('finds it %s', (_form, text) => {
    expect(mask(`<${text}>`, secret).replace(/=+>$/, '>')).toBe('<••••>');
  });

  it('finds one with an emoji in JSON, whether the writer escapes it or not', () => {
    const value = 'a"🔑/b';
    expect(mask(JSON.stringify({ k: value }), value)).toBe('{"k":"••••"}');
    expect(mask('{"k":"a\\"\\ud83d\\uDD11\\/b"}', value)).toBe('{"k":"••••"}');
  });

  it('finds Base64 with a slash that JSON escapes', () => {
    const value = '???>>>~~~';
    const text = JSON.stringify({ k: Buffer.from(value).toString('base64') }).replaceAll(
      '/',
      '\\/'
    );
    expect(text).toContain('\\/');
    expect(mask(text, value)).toBe('{"k":"••••"}');
  });

  it.each(['', 'u', 'us', 'usr'])('finds it in Base64 after %j', before => {
    const text = Buffer.from(`${before}:hunter22:x`).toString('base64');
    const masked = mask(text, 'hunter22');
    expect(masked).toContain('••••');
    const left = Buffer.from(masked.split('••••')[1], 'base64').toString();
    expect(left).not.toContain('2');
    expect(masked.length).toBeLessThan(text.length);
  });

  it('hides overlapping secrets whole, and finds short ones', () => {
    expect(mask('xabcdex', 'abc', 'cde')).toBe('x••••x');
    expect(mask('pin=42 cHc=', '42', 'pw')).toBe('pin=•••• ••••');
    expect(mask('nothing here', '', 'secret')).toBe('nothing here');
    expect(mask('a.b axb', 'a.b')).toBe('•••• axb');
  });

  it('stays fast on text that almost matches', () => {
    const started = performance.now();
    mask('\\'.repeat(20_000), `${'\\'.repeat(30)}x`);
    mask('%25'.repeat(20_000), `${'%25'.repeat(30)}x`);
    expect(performance.now() - started).toBeLessThan(3000);
  });
});
