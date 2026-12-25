import { describe, expect, it } from 'vitest';
import type { HttpField } from './collection.types';
import { fillUrl } from './fillUrl';
import { ownQueryOf, readShownUrl, shownUrl, withParamsApart } from './urlParams';
import { createVariableScope } from './variables';

const row = (
  id: string,
  name: string,
  value: string,
  more: Partial<HttpField> = {}
): HttpField => ({
  id,
  name,
  value,
  ...more
});
const scope = createVariableScope({
  collection: { variables: [row('v', 'a&b', 'x y'), row('w', 'host', 'https://h.test')] }
});
/** What a server reads. A parameter's `/` or `:` goes out encoded, which means the same. */
const sent = ({ url, params }: { url: string; params: HttpField[] }): unknown => {
  const filled = fillUrl(url, params, scope);
  if (!filled.ok) return filled.problems;
  const { pathname, search, searchParams } = new URL(filled.value.url.text);
  return { pathname, pieces: search.split('&').length, pairs: [...searchParams] };
};

const TYPED = [
  'https://h.test',
  'https://h.test/?',
  'https://h.test/a?x=1',
  'https://h.test/a?x=1&y=2',
  'https://h.test/a?x=1&',
  'https://h.test/a?x=1&flag',
  'https://h.test/a?flag&x=1',
  'https://h.test/a?x=1&flag&y=2',
  'https://h.test/a?x=a+b&y=2',
  'https://h.test/a?x=a%2Bb&y=100%25',
  'https://h.test/a?x=a%2fb&y=2',
  'https://h.test/a?x=100%&y=2',
  'https://h.test/a?x=1#part',
  'https://h.test/a?flag&x=1#part?y=2',
  'https://h.test/a?x=a?b/c:d&y=ü ä',
  'https://h.test/a?=1&==&=',
  'https://h.test/a?x={{a&b}}&{{a&b}}=1',
  '{{host}}/a?x={{ a&b }}'
];

describe('the URL field', () => {
  it.each(TYPED)('shows %s as it was typed, and sends the same', text => {
    const read = readShownUrl(text, []);
    expect(shownUrl(read)).toBe(text);
    expect(sent(read)).toEqual(sent({ url: text, params: [] }));
    const apart = withParamsApart({ url: text, params: [] });
    expect(shownUrl(apart)).toBe(text);
    expect(sent(apart)).toEqual(sent({ url: text, params: [] }));
  });

  it('shows the parameters that are on, encoded where they would be read as something else', () => {
    const params = [
      row('1', 'q', 'a&b=c'),
      row('2', 'off', '1', { enabled: false }),
      row('3', '', ''),
      row('4', 'n=1', '#+%')
    ];
    expect(shownUrl({ url: '/s?own', params })).toBe('/s?own&q=a%26b=c&n%3D1=%23%2B%25');
    expect(shownUrl({ url: '/s?own&', params: params.slice(0, 1) })).toBe('/s?own&q=a%26b=c');
    expect(shownUrl({ url: '/s#top', params: params.slice(0, 1) })).toBe('/s?q=a%26b=c#top');
  });

  it('says what the URL has of its own', () => {
    expect(ownQueryOf('/s?flag&x=a+b#top')).toBe('flag&x=a+b');
    expect(ownQueryOf('/s?')).toBeUndefined();
    expect(ownQueryOf('/{{a?b}}')).toBeUndefined();
  });
});

describe('the rows, as the URL is edited', () => {
  const before = [
    row('a', 'page', '1', { description: 'From 1' }),
    row('off', 'debug', 'true', { enabled: false }),
    row('b', 'size', '20', { description: 'Up to 100' }),
    row('new', '', '')
  ];
  const ids = (text: string) =>
    readShownUrl(text, before).params.map(({ id, name, value }) => `${id}:${name}=${value}`);

  it('keep their ids, their descriptions and the rows that are off', () => {
    expect(ids('/s?page=2&size=20')).toEqual(['a:page=2', 'off:debug=true', 'b:size=20', 'new:=']);
    expect(readShownUrl('/s?page=2&size=20', before).params[0].description).toBe('From 1');
  });

  it('go when their pair goes, and only they', () => {
    expect(ids('/s?size=20')).toEqual(['off:debug=true', 'b:size=20', 'new:=']);
    expect(ids('/s?page=1')).toEqual(['a:page=1', 'off:debug=true', 'new:=']);
    expect(ids('/s')).toEqual(['off:debug=true', 'new:=']);
  });

  it('come where they were typed', () => {
    expect(ids('/s?page=1&x=1&size=20')).toEqual([
      'a:page=1',
      'url-1:x=1',
      'off:debug=true',
      'b:size=20',
      'new:='
    ]);
    expect(ids('/s?x=1&page=1&size=20')[0]).toBe('url-1:x=1');
    expect(ids('/s?page=1&size=20&x=1&y=2').slice(2)).toEqual([
      'b:size=20',
      'url-1:x=1',
      'url-2:y=2',
      'new:='
    ]);
  });

  it('are found again after a pair that was half typed', () => {
    const half = readShownUrl('/s?page=1&size=20&s', before);
    expect(half).toEqual({ url: '/s?page=1&size=20&s', params: [before[1], before[3]] });
    expect(ids('/s?page=1&size=20&s=')).toEqual([
      'a:page=1',
      'off:debug=true',
      'b:size=20',
      'url-1:s=',
      'new:='
    ]);
  });
});
