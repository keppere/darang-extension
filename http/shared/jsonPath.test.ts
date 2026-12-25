import { describe, expect, it } from 'vitest';
import { filterJson } from './jsonPath';

const shop = JSON.stringify({
  store: {
    book: [
      { title: 'A', price: 8.95, tags: ['x'] },
      { title: 'B', price: 12.99, isbn: '0-1' },
      { title: 'C', price: 22.5, isbn: '0-2', 'odd key': true }
    ],
    bicycle: { price: 19.95 }
  }
});
const find = (path: string, text = shop): unknown => JSON.parse(filterJson(text, path).text);

describe('filterJson', () => {
  it.each([
    ['$.store.bicycle.price', [19.95]],
    ['store.bicycle.price', [19.95]],
    ['.store.bicycle.price', [19.95]],
    ['$.store.book[0].title', ['A']],
    ['$.store.book[-1].title', ['C']],
    ['$.store.book[9].title', []],
    ['$.store.book[0,2].title', ['A', 'C']],
    ['$.store.book[1:].title', ['B', 'C']],
    ['$.store.book[:-1].title', ['A', 'B']],
    ['$.store.book[::2].title', ['A', 'C']],
    ['$.store.book[::-1].title', ['C', 'B', 'A']],
    ['$..price', [8.95, 12.99, 22.5, 19.95]],
    ['$.store.book[*].title', ['A', 'B', 'C']],
    ['$.store.*.price', [19.95]],
    ['$.store.book[?(@.price < 13)].title', ['A', 'B']],
    ["$.store.book[?@.title == 'B'].price", [12.99]],
    ["$.store.book[?(@.title != 'B')].title", ['A', 'C']],
    ['$..book[?(@.isbn)].title', ['B', 'C']],
    ['$..book[?(@.tags[0] == "x")].title', ['A']],
    ["$..['odd key']", [true]],
    ['$.none.of.this', []]
  ])('finds %s', (path, expected) => {
    expect(find(path)).toEqual(expected);
  });

  it('counts, and gives values as they are written', () => {
    expect(filterJson('{"id":12345678901234567890}', '$.id')).toEqual({
      text: '[\n  12345678901234567890\n]',
      count: 1
    });
    expect(find('$')).toEqual([JSON.parse(shop)]);
    expect(find('$[*].a', '{"a":1}\n{"a":2}')).toEqual([1, 2]);
    expect(find('$.é', '{"\\u00e9":1}')).toEqual([1]);
    expect(filterJson('{"pin":••••}', '$.pin').text).toContain('••••');
  });

  it.each([
    '$.',
    '$[',
    '$[0',
    "$['a",
    '$[?(@.a == )]',
    '$[?(1 == 1)]',
    '$.a b',
    '$[::0]',
    '$[?(@.a',
    '$x()'
  ])('refuses %s in words', path => expect(() => filterJson(shop, path)).toThrow(/filter|step/i));

  it('refuses a text that is no JSON', () => {
    expect(() => filterJson('<p>', '$.a')).toThrow('not complete JSON');
  });

  it('gives up on a path that multiplies', () => {
    const nested = '['.repeat(3000) + ']'.repeat(3000);
    expect(() => filterJson(nested, '$..*..*..*')).toThrow('Make it more specific');
  });
});
