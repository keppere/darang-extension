import { describe, expect, it } from 'vitest';
import { documentTable, shownDocument } from './documentPage';

const page = (...documents: string[]) =>
  documents.map(documentEjson =>
    shownDocument({ kind: 'document', documentEjson, byteLength: documentEjson.length })
  );

describe('documentTable', () => {
  it('has a column per field, _id first, and tells null from a missing field', () => {
    const { columns, rows } = documentTable(
      page(
        '{"b":{"$numberInt":"1"},"_id":{"$numberInt":"1"}}',
        '{"_id":{"$numberInt":"2"},"c":null,"d":{"x":["y"]}}'
      )
    );
    expect(columns).toEqual([
      { name: '_id', type: 'int32' },
      { name: 'b', type: 'int32' },
      { name: 'c', type: 'null' },
      { name: 'd', type: 'object' }
    ]);
    expect(rows.map(row => ({ ...row }))).toEqual([
      { _id: '1', b: '1', c: '', d: '' },
      { _id: '2', b: '', c: null, d: '{ x: ["y"] }' }
    ]);
  });

  it('says mixed when the types differ, null aside', () => {
    const { columns } = documentTable(
      page('{"a":null,"b":"x"}', '{"a":"x","b":{"$numberInt":"1"}}', '{"a":null}')
    );
    expect(columns).toEqual([
      { name: 'a', type: 'string' },
      { name: 'b', type: 'mixed' }
    ]);
  });

  it('tells lookalikes apart in a column of several types', () => {
    const { rows } = documentTable(
      page(
        '{"a":{"$numberInt":"10"}}',
        '{"a":"10"}',
        '{"a":{"$numberLong":"10"}}',
        '{"a":null}',
        '{"b":true}'
      )
    );
    expect(rows.map(row => row.a)).toEqual(['10', '"10"', 'NumberLong("10")', null, '']);
  });

  it('keeps fields named like members of every object', () => {
    const { columns, rows } = documentTable(
      page('{"__proto__":"p","constructor":"c"}', '{"a":"1"}')
    );
    expect(columns.map(column => column.name)).toEqual(['__proto__', 'constructor', 'a']);
    expect(Object.entries(rows[0])).toContainEqual(['__proto__', 'p']);
    expect(rows[1].constructor).toBe('');
  });

  it('shows what is known of a stub', () => {
    const stub = shownDocument({ kind: 'stub', keyEjson: '{"_id":"big"}', byteLength: 2_000_000 });
    expect({ ...documentTable([stub]).rows[0] }).toEqual({ _id: 'big' });
  });
});
