import { describe, expect, it } from 'vitest';
import { prettyJsonText, singleJsonMatch } from './redisJsonText';

describe('prettyJsonText', () => {
  it.each([
    '{"a":1,"b":[2,{"c":null}],"d":"x, y: {z}"}',
    ' [ ] ',
    '{"empty":{},"list":[[],[1,[2]]]}',
    '"a \\"quoted\\" \\\\ string"',
    '{"é":"日本","":true}',
    '42'
  ])('indents %s as JSON.stringify does', text => {
    expect(prettyJsonText(text)).toBe(JSON.stringify(JSON.parse(text), null, 2));
  });

  it('keeps every value as it is written', () => {
    expect(prettyJsonText('{"id":12345678901234567890,"p":1.10,"e":1E400,"s":"\\u00e9"}')).toBe(
      '{\n  "id": 12345678901234567890,\n  "p": 1.10,\n  "e": 1E400,\n  "s": "\\u00e9"\n}'
    );
  });

  it('is null for text that is not JSON', () => {
    expect(prettyJsonText('hello')).toBeNull();
    expect(prettyJsonText('{"a":1')).toBeNull();
  });

  it('copes with long strings and deep nesting', () => {
    const long = JSON.stringify({ text: 'x\\n"'.repeat(200_000) });
    expect(JSON.parse(prettyJsonText(long) ?? '')).toEqual(JSON.parse(long));
    const deep = '['.repeat(3000) + ']'.repeat(3000);
    expect(prettyJsonText(deep)?.length).toBeLessThan(1_000_000);
  });
});

describe('singleJsonMatch', () => {
  it('takes the one match out as it is written', () => {
    expect(singleJsonMatch('[{"id":12345678901234567890}]')).toBe('{"id":12345678901234567890}');
    expect(singleJsonMatch(' [ [1, 2] ] ')).toBe('[1, 2]');
  });

  it('is null for no match, several, or no list', () => {
    for (const text of ['[]', '[1,2]', '{"a":1}', 'nope']) expect(singleJsonMatch(text)).toBeNull();
  });
});
