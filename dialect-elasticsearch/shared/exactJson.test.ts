import { describe, expect, it } from 'vitest';
import { isContainer, numberText, parseExactJson } from './exactJson';

describe('parseExactJson', () => {
  it.each([
    '{"id":9007199254740993,"price":1.10,"n":[1.0,-0,1e400,12]}',
    '{"text":"9007199254740993","none":null,"ok":true}'
  ])('gives back the same text: %s', text => {
    expect(JSON.stringify(parseExactJson(text))).toBe(text);
  });

  it('keeps a number a JavaScript number holds as one', () => {
    expect(parseExactJson('[1,2.5]')).toEqual([1, 2.5]);
  });
});

describe('numberText', () => {
  it('has the digits of a number and nothing for other values', () => {
    expect(numberText(parseExactJson('9007199254740993'))).toBe('9007199254740993');
    expect(numberText(2.5)).toBe('2.5');
    expect([null, '1', true, {}].map(numberText)).toEqual(Array(4).fill(undefined));
  });
});

it('does not take a raw number for an object', () => {
  expect(isContainer(parseExactJson('1.10'))).toBe(false);
  expect(isContainer([])).toBe(true);
});
