import { describe, expect, it } from 'vitest';
import { parseExactJson } from '@ext/dialect-elasticsearch/shared/exactJson';
import { applyChanges, newDocument, valueForField } from './documentEdit';

const written = (value: unknown) => JSON.stringify(value);

describe('valueForField', () => {
  it.each([
    ['20', 'integer', '20'],
    [' -3.5 ', 'double', '-3.5'],
    ['.5', 'float', '0.5'],
    ['9007199254740993', 'long', '9007199254740993'],
    ['+9007199254740993', 'long', '9007199254740993'],
    ['9007199254740993.', 'long', '9007199254740993'],
    ['-.5', 'float', '-0.5'],
    ['007', 'integer', '7'],
    ['12abc', 'integer', '"12abc"'],
    ['', 'integer', '""'],
    ['true', 'boolean', 'true'],
    ['0', 'boolean', 'false'],
    [1, 'boolean', 'true'],
    ['yes', 'boolean', '"yes"'],
    ['20', 'keyword', '"20"'],
    ['20', undefined, '"20"'],
    [20, 'integer', '20'],
    ['[1,2]', 'text', '"[1,2]"'],
    ['["x"]', 'keyword', '"[\\"x\\"]"'],
    ['[1,2]', 'integer', '[1,2]'],
    ['{"a":1.10}', 'object', '{"a":1.10}'],
    ['{not json', 'object', '"{not json"'],
    [null, 'keyword', 'null']
  ])('writes %j in a field of type %s as %s', (value, type, expected) => {
    expect(written(valueForField(value, type))).toBe(expected);
  });

  it('keeps the form the document has', () => {
    expect(valueForField('7', 'integer', '5')).toBe('7');
    expect(valueForField('1', 'boolean', 'false')).toBe('true');
    expect(valueForField('["a","b"]', 'keyword', ['a'])).toEqual(['a', 'b']);
  });

  it('gives an object its untouched numbers back', () => {
    const stored = parseExactJson('{"id":9007199254740993,"price":1.10,"tags":["a"],"gone":1}');
    const edited = '{"id":"9007199254740993","price":1.1,"tags":["b"]}';
    expect(written(valueForField(edited, 'object', stored))).toBe(
      '{"id":9007199254740993,"price":1.10,"tags":["b"]}'
    );
  });
});

describe('applyChanges', () => {
  const edit = (document: string, changes: Record<string, unknown>, types = {}) => {
    const stored = parseExactJson(document) as Record<string, unknown>;
    applyChanges(stored, changes, new Map(Object.entries(types)));
    return written(stored);
  };

  it('changes one field and nothing else', () => {
    expect(
      edit('{"big":9007199254740993,"n":1.10,"x":null,"t":"a"}', { t: 'b' }, { t: 'text' })
    ).toBe('{"big":9007199254740993,"n":1.10,"x":null,"t":"b"}');
  });

  it('replaces an object, so a removed key is gone', () => {
    expect(edit('{"o":{"a":1,"b":2}}', { o: '{"a":1}' }, { o: 'object' })).toBe('{"o":{"a":1}}');
  });

  it.each([
    ['{"a.b":1}', '{"a.b":2}'],
    ['{"a":{"b":1}}', '{"a":{"b":2}}'],
    ['{"a":{}}', '{"a":{"b":2}}'],
    ['{"c":1}', '{"c":1,"a.b":2}']
  ])('finds the field a.b in %s', (before, after) => {
    expect(edit(before, { 'a.b': '2' }, { 'a.b': 'long' })).toBe(after);
  });

  it('does not replace an object the grid had only a part of', () => {
    const stored = { o: { a: 1, list: [{ b: 1, c: 2 }] } };
    const change = { o: '{"a":2}' };
    expect(() => applyChanges(stored, change, new Map(), { o: { a: 1 } })).toThrow(/only a part/);
    expect(() =>
      applyChanges(stored, change, new Map(), { o: { a: 1, list: [{ b: 1 }] } })
    ).toThrow(/only a part/);
    expect(stored.o.a).toBe(1);
    applyChanges(stored, change, new Map(), structuredClone(stored));
    expect(stored).toEqual({ o: { a: 2 } });
  });

  it('changes the field where it is when two objects begin like its name', () => {
    expect(edit('{"a":{"x":1},"a.b":{"c":2}}', { 'a.b.c': 3 })).toBe('{"a":{"x":1},"a.b":{"c":3}}');
    expect(edit('{"a":{"x":1}}', { 'a.b.c': 3 })).toBe('{"a":{"x":1,"b.c":3}}');
  });

  it('keeps a boolean of an unknown type a boolean', () => {
    expect(edit('{"on":false}', { on: 'true' })).toBe('{"on":true}');
  });

  it('writes fields that begin with an underscore, and no metadata', () => {
    expect(
      edit('{"_note":"a","_id":"own"}', { _note: 'b', _id: 'x', _score: 3, '_source._id': 'mine' })
    ).toBe('{"_note":"b","_id":"mine"}');
  });
});

describe('newDocument', () => {
  const types = new Map([
    ['n', 'long'],
    ['o.id', 'long']
  ]);

  it('leaves out the metadata and the columns nobody filled', () => {
    const values = { _id: '1', _index: 'i', _routing: 'r', n: '5', empty: null, 'p.q': 'x' };
    expect(newDocument(values, types)).toEqual({ n: 5, 'p.q': 'x' });
  });

  it('writes the long numbers of a copied object as numbers', () => {
    const values = { o: { id: '9007199254740993', phone: '9007199254740993' } };
    expect(written(newDocument(values, types))).toBe(
      '{"o":{"id":9007199254740993,"phone":"9007199254740993"}}'
    );
  });
});
