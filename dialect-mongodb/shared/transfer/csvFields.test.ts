import { describe, expect, it } from 'vitest';
import { offeredFields } from './csvFields';
import { readFileDocument } from './fileEjson';

const offered = (...documents: string[]) =>
  offeredFields(documents.map(readFileDocument)).map(({ path, isLeaf }) =>
    isLeaf ? path : `(${path})`
  );

describe('offeredFields', () => {
  it('lists fields in the order they are met, the ones inside a document after it', () => {
    const first = '{"_id":1,"a":{"b":1,"c":{"d":true}},"tags":[{"x":1}]}';
    expect(offered(first, '{"z":1,"a":{"e":1}}')).toEqual([
      '_id',
      '(a)',
      'a.b',
      '(a.c)',
      'a.c.d',
      'a.e',
      'tags',
      'z'
    ]);
  });

  it('offers a field that is a document only in some as a column too', () => {
    expect(offered('{"a":{"b":1}}', '{"a":"text"}')).toEqual(['a', 'a.b']);
    expect(offered('{"a":{"b":1}}', '{"a":null}')).toEqual(['(a)', 'a.b']);
    expect(offered('{"a":{},"n":null}')).toEqual(['a', 'n']);
  });

  it('stops at a thousand fields', () => {
    const wide = `{${Array.from({ length: 3_000 }, (_, n) => `"f${n}":1`).join()}}`;
    expect(offered(wide)).toHaveLength(1_000);
  });
});
