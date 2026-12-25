import { describe, expect, it } from 'vitest';
import { basicCredentials } from './headers';
import {
  base64Marked,
  encodeMarked,
  joinMarked,
  maskMarked,
  plainText,
  secretNamesIn,
  secretText,
  withSpans
} from './markedText';
import { encodeUrlValue } from './percentEncoding';

describe('marked text', () => {
  it('moves the marks when texts are joined and encoded', () => {
    const joined = joinMarked([plainText('a b='), secretText('s&t', 'token'), plainText('!')]);
    const encoded = encodeMarked(joined, encodeUrlValue);
    expect(encoded.text).toBe('a%20b%3Ds%26t%21');
    const [span] = encoded.secrets;
    expect(encoded.text.slice(span.start, span.end)).toBe('s%26t');
    expect(maskMarked(encoded)).toBe('a%20b%3D••••%21');
  });

  it('marks every Base64 group that holds a bit of the secret', () => {
    const basic = basicCredentials(plainText('user'), secretText('pässword', 'pw'));
    expect(basic.text).toBe(`Basic ${Buffer.from('user:pässword').toString('base64')}`);
    expect(maskMarked(basic)).toBe('Basic dXNl••••');
    expect(maskMarked(base64Marked(plainText('abc')))).toBe('YWJj');
  });

  it('masks neighbours once, joins overlapping marks and leaves out empty ones', () => {
    expect(maskMarked(joinMarked([secretText('a', 'x'), secretText('b', 'y')]))).toBe('••••');
    expect(secretText('', 'x').secrets).toEqual([]);
    const overlapping = withSpans('abcdef', [
      { start: 2, end: 5, names: ['b'] },
      { start: 1, end: 3, names: ['a'] }
    ]);
    expect(overlapping.secrets).toEqual([{ start: 1, end: 5, names: ['a', 'b'] }]);
    expect(secretNamesIn(overlapping, secretText('z', 'a'))).toEqual(['a', 'b']);
  });
});
