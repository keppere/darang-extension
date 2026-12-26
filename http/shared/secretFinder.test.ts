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

  describe('in JSON that is a string of other JSON', () => {
    const asString = (text: string): string => JSON.stringify(text);
    const ascii = (text: string): string =>
      text.replace(
        /[^\x20-\x7e]/g,
        unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`
      );

    it.each(['pw"Quote', 'back\\slash', 'a\nb\tc', 'wörd"é', 'a/b"c', '\\"\\\\""', '🔑"x'])(
      'finds %j however deep it is, up to four strings',
      value => {
        let text = JSON.stringify({ k: value });
        for (let depth = 1; depth <= 4; depth += 1) {
          for (const form of [text, ascii(text), text.replaceAll('/', '\\/')]) {
            expect(mask(form, value)).toMatch(/^[{"\\]*k["\\]*:["\\]*••••["\\]*\}["\\]*$/);
          }
          text = asString(depth % 2 === 0 ? ascii(text) : text);
        }
      }
    );

    it.each(['Base64', 'an address'])('finds the escaped value in %s', form => {
      const value = 'pw"Quote\\7782';
      const body = JSON.stringify({ k: value });
      if (form === 'Base64') {
        const masked = mask(Buffer.from(body).toString('base64'), value);
        const [before, after] = masked.split('••••');
        expect(Buffer.from(before, 'base64').toString()).not.toContain('pw');
        expect(after.length).toBeLessThan(6);
      } else {
        expect(mask(encodeURIComponent(body), value)).toBe('%7B%22k%22%3A%22••••%22%7D');
      }
    });
  });

  describe('in a page', () => {
    const value = `p<w>"&'é/\\7`;
    const page = (text: string): string =>
      text.replace(
        /[&<>"']/g,
        c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? '&#39;'
      );

    it.each([
      ['with names', page(value)],
      ['escaped twice', page(page(value))],
      ['with numbers', [...value].map(c => `&#${c.codePointAt(0)};`).join('')],
      ['in hex', [...value].map(c => `&#x${c.codePointAt(0)?.toString(16)};`).join('')],
      ['of a JSON body', page(JSON.stringify(value).slice(1, -1))]
    ])('finds it %s', (_how, text) => {
      const plain = text.replace(/&#(?:112|119|55|x70|x77|x37);/g, digit =>
        String.fromCodePoint(Number(digit.slice(2, -1).replace('x', '0x')))
      );
      expect(mask(`<p>${plain}</p>`, value)).toBe('<p>••••</p>');
    });
  });

  it.each([0, 1, 2, 3, 4, 5, 7, 8, 12, 15])('finds a slash after %i backslashes', count => {
    // Some of the writers of JSON within JSON escape a slash, and the others double what those wrote.
    expect(mask(`"a${'\\'.repeat(count)}/b"`, 'a/b')).toBe('"••••"');
  });

  it.each([1, 2, 4, 8])('finds plain letters written as codes after %i backslashes', count => {
    const text = [...'abc'].map(c => `${'\\'.repeat(count)}u00${c.charCodeAt(0).toString(16)}`);
    expect(mask(`"${text.join('')}"`, 'abc')).toBe('"••••"');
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

  describe('a long secret, such as a token or a private key', () => {
    const long = Array.from(
      { length: 20_000 },
      (_, i) => 'aZ9+/=% é"\\\n25'[(i * 7 + (i >> 3)) % 14]
    ).join('');

    it.each([
      ['raw', long],
      ['percent-encoded', encodeURIComponent(long)],
      ['percent-encoded twice', encodeURIComponent(encodeURIComponent(long))],
      ['in JSON', JSON.stringify(long).slice(1, -1)],
      ['Base64', Buffer.from(long).toString('base64')]
    ])('is found %s', (_form, text) => {
      expect(mask(`<${text}>`, long).replace(/=+>$/, '>')).toBe('<••••>');
    });

    it.each([0, 1, 2])('is found in the Base64 of a longer text, %i characters in', offset => {
      const text = Buffer.from(`${'u'.repeat(offset)}${long}:rest`).toString('base64');
      expect(mask(text, long)).toMatch(/^\w{0,2}••••[\w=]{0,10}$/);
    });

    it.each(['x', 'B', '5', 'é', '😀', '%'])('is found when it is only %s', character => {
      const value = character.repeat(1000);
      expect(mask(`a ${value} b`, value)).toBe('a •••• b');
      expect(mask(`a ${encodeURIComponent(value)} b`, value)).toBe('a •••• b');
    });

    it('is found where a percent sign and digits stand at the end of an expression', () => {
      for (let length = 240; length < 256; length += 1) {
        const value = `${'k'.repeat(length)}%2525252${'m'.repeat(300)}`;
        expect(mask(value, value)).toBe('••••');
        expect(mask(encodeURIComponent(value), value)).toBe('••••');
      }
    });

    it.each(['&amp;', '&#38;', '&&'])('is found where %s is at the end of an expression', end => {
      const page = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
      for (let length = 238; length < 252; length += 1) {
        const value = `<${'k'.repeat(length)}${end}${'m'.repeat(300)}`;
        expect(mask(page(value), value)).toBe('••••');
        expect(mask(page(page(value)), value)).toBe('••••');
      }
    });

    it('is found when it is a percent sign that is encoded very often', () => {
      const value = `%${'25'.repeat(3000)}`;
      expect(mask(value, value)).toBe('••••');
    });

    it('is not found when only its beginning is there, and is found right after that', () => {
      const value = `${'ab'.repeat(300)}c`;
      const beginning = 'ab'.repeat(299);
      expect(mask(beginning, value)).toBe(beginning);
      expect(mask(`ab${value}`, value)).toBe('ab••••');
    });
  });

  it('stays fast on text that almost matches', () => {
    const started = performance.now();
    mask('\\'.repeat(20_000), `${'\\'.repeat(30)}x`);
    mask('\\'.repeat(20_000), `${'\\/"'.repeat(30)}x`);
    mask('%25'.repeat(20_000), `${'%25'.repeat(30)}x`);
    for (const backslashes of ['\\', '\\\\', '\\\\\\\\']) {
      mask(`${backslashes}u0001`.repeat(2000), `${'\x01'.repeat(40)}x`);
      mask(`${backslashes}/`.repeat(2000), `${'/'.repeat(40)}x`);
    }
    mask('&amp;'.repeat(4000), `${'&'.repeat(40)}x`);
    mask(`&${'amp;'.repeat(4000)}`, `${'&'.repeat(40)}x`);
    expect(performance.now() - started).toBeLessThan(3000);
  });
});
