import { describe, expect, it } from 'vitest';
import { documentRows, MAX_RESULT_COLUMNS } from './resultRows';
import { mongoObject, type MongoObject, type MongoValue } from './mongoValue';

const doc = (fields: Record<string, MongoValue>): MongoObject =>
  mongoObject(Object.entries(fields));
const text = (value: string): MongoValue => ({ kind: 'string', value });
const int = (value: number): MongoValue => ({ kind: 'int', text: String(value) });
const long = (value: string): MongoValue => ({ kind: 'long', text: value });
const date = (ms: number): MongoValue => ({ kind: 'date', ms: String(ms) });
const nil: MongoValue = { kind: 'null' };

describe('documentRows', () => {
  it('makes a column of every top-level field, _id first', () => {
    const { fields } = documentRows([
      doc({ name: text('a') }),
      doc({ total: int(1), _id: int(2) })
    ]);
    expect(fields.map(field => field.name)).toEqual(['_id', 'name', 'total']);
  });

  it('tells a missing field from a null', () => {
    const { fields, rows } = documentRows([doc({ a: nil, b: int(1) }), doc({ b: int(2) })]);
    expect(rows).toStrictEqual([{ a: null, b: 1 }, { b: 2 }]);
    expect(fields.map(field => field.sparse)).toEqual([true, undefined]);
  });

  it('names the type of a column, and says when it is mixed', () => {
    const { fields } = documentRows([
      doc({ a: int(1), b: nil, c: int(1), d: nil }),
      doc({ a: text('1'), b: int(1), c: int(2), d: nil })
    ]);
    expect(fields.map(field => field.type)).toEqual(['mixed', 'int', 'int', 'null']);
    expect(fields.map(field => field.isMixed)).toEqual([true, undefined, undefined, undefined]);
  });

  it('never rounds a number', () => {
    const { rows } = documentRows([
      doc({ a: long('9223372036854775807'), b: long('5'), c: { kind: 'decimal', text: '0.10' } })
    ]);
    expect(rows).toEqual([{ a: '9223372036854775807', b: 5, c: '0.10' }]);
  });

  it('shows plain digits in a column of several numeric types', () => {
    const { fields, rows } = documentRows([
      mongoObject([['n', { kind: 'int', text: '20' }]]),
      mongoObject([['n', { kind: 'decimal', text: '19.90' }]]),
      mongoObject([['n', { kind: 'long', text: '9007199254740993' }]])
    ]);
    expect(fields[0].type).toBe('number');
    expect(rows.map(row => row.n)).toEqual([20, '19.90', '9007199254740993']);
  });

  it('shows a value of a mixed column so that its type can be read', () => {
    const { rows } = documentRows([doc({ a: long('9223372036854775807') }), doc({ a: date(0) })]);
    expect(rows[0].a).toBe('NumberLong("9223372036854775807")');
    expect(rows[1].a).toBe('ISODate("1970-01-01T00:00:00.000Z")');
  });

  it('gives a date column as instants with milliseconds and zone', () => {
    const { fields, rows } = documentRows([doc({ at: date(1_700_000_000_123) })]);
    expect(fields[0]).toMatchObject({ type: 'date', temporal: 'instant' });
    expect(rows[0].at).toBe('2023-11-14T22:13:20.123+00:00');
  });

  it('shows nested values as shell text', () => {
    const { rows } = documentRows([
      doc({ address: doc({ city: text('Oslo') }), tags: { kind: 'array', items: [int(1)] } })
    ]);
    expect(rows).toEqual([{ address: '{ city: "Oslo" }', tags: '[1]' }]);
  });

  it('takes a field named __proto__ for a field', () => {
    const { rows } = documentRows([mongoObject([['__proto__', int(1)]])]);
    expect(Object.entries(rows[0])).toEqual([['__proto__', 1]]);
  });

  it('names the fields that a document has more than once', () => {
    const twice = mongoObject([
      ['a', int(1)],
      ['a', int(2)],
      ['b', int(3)]
    ]);
    const { rows, fields, repeatedFields } = documentRows([twice, doc({ b: int(1) })]);
    expect(repeatedFields).toEqual(['a']);
    expect(rows[0]).toEqual({ a: 2, b: 3 });
    expect(fields[0].sparse).toBe(true);
  });

  it('gives a row no more than the fields of its document, whatever the others have', () => {
    const documents = Array.from({ length: 200 }, (_, row) => doc({ [`f${row}`]: int(row) }));
    const { rows, fields } = documentRows(documents);
    expect(fields).toHaveLength(200);
    expect(rows.map(row => Object.keys(row).length)).toEqual(rows.map(() => 1));
  });

  it('stops at the column limit and says how many fields it left out', () => {
    const wide = mongoObject(
      Array.from({ length: MAX_RESULT_COLUMNS + 5 }, (_, i): [string, MongoValue] => [
        `f${i}`,
        int(i)
      ])
    );
    const { fields, omittedFields } = documentRows([wide]);
    expect(fields).toHaveLength(MAX_RESULT_COLUMNS);
    expect(omittedFields).toBe(5);
  });
});
