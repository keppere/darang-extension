import { describe, expect, it } from 'vitest';
import {
  mongoArray,
  mongoBool,
  mongoObject,
  mongoString,
  type MongoObject,
  type MongoValue
} from './mongoValue';
import { readFileValue } from './transfer/fileEjson';
import { resultCellJson } from './resultJson';
import { documentRows } from './resultRows';

const doc = (fields: Record<string, MongoValue>): MongoObject =>
  mongoObject(Object.entries(fields));
const int = (text: string): MongoValue => ({ kind: 'int', text });
const long = (text: string): MongoValue => ({ kind: 'long', text });
const double = (text: string): MongoValue => ({ kind: 'double', text });
const decimal = (text: string): MongoValue => ({ kind: 'decimal', text });
const date: MongoValue = { kind: 'date', ms: '1700000000123' };
const id: MongoValue = { kind: 'objectId', hex: '64b7f0f0f0f0f0f0f0f0f0f0' };

/** The JSON of the cells of one column, through the grid's rows. Null and plain cells as the host writes them. */
function columnJson(...values: MongoValue[]): string[] {
  const { rows, fields } = documentRows(values.map(value => doc({ v: value })));
  return rows.map(row => resultCellJson(row.v, fields[0].type) ?? JSON.stringify(row.v));
}

describe('resultCellJson', () => {
  it('gives nested values back as structure, with their types', () => {
    expect(
      columnJson(
        doc({ city: mongoString('Leeds'), at: date, ref: id, n: int('5'), l: long('5') }),
        doc({ tags: mongoArray([mongoString('a'), double('5.0'), decimal('0.10')]) })
      )
    ).toEqual([
      '{"city":"Leeds","at":{"$date":"2023-11-14T22:13:20.123Z"},"ref":{"$oid":"64b7f0f0f0f0f0f0f0f0f0f0"},"n":5,"l":{"$numberLong":"5"}}',
      '{"tags":["a",5.0,{"$numberDecimal":"0.10"}]}'
    ]);
  });

  const everyType: Record<string, MongoValue> = {
    object: doc({ a: doc({}), b: mongoArray([]) }),
    array: mongoArray([mongoArray([int('1')]), mongoBool(true), { kind: 'null' }]),
    'object with a reserved key': doc({ $oid: mongoString('not an id') }),
    objectId: id,
    date,
    'date before 1970': { kind: 'date', ms: '-62135596800000' },
    'last date': { kind: 'date', ms: '8640000000000000' },
    'date beyond JavaScript': { kind: 'date', ms: '9000000000000000' },
    long: long('5'),
    'large long': long('9007199254740993'),
    double: double('5.0'),
    'minus zero': double('-0.0'),
    NaN: double('NaN'),
    decimal: decimal('0.10'),
    binary: { kind: 'binary', base64: 'AAEC/w==', subtype: 0 },
    regex: { kind: 'regex', pattern: '^a/b', options: 'i' },
    timestamp: { kind: 'timestamp', seconds: 1700000000, increment: 3 },
    code: { kind: 'code', code: 'function () { return 1 }' },
    undefined: { kind: 'undefined' },
    minKey: { kind: 'minKey' }
  };
  for (const [name, value] of Object.entries(everyType)) {
    it(`keeps the type of a column: ${name}`, () => {
      expect(readFileValue(columnJson(value)[0])).toEqual(value);
    });
    if (['long', 'double'].includes(name)) continue;
    it(`keeps the type in a mixed column: ${name}`, () => {
      expect(readFileValue(columnJson(value, mongoString('x'), mongoBool(true))[0])).toEqual(value);
    });
  }

  it.each(['{}', '[1, 2]', '{ a: 1 }', '"quoted"', 'ObjectId("64b7f0f0f0f0f0f0f0f0f0f0")', 'NaN'])(
    'keeps the text %s a text among other types',
    text => {
      expect(columnJson(mongoString(text), int('1'))[0]).toBe(JSON.stringify(text));
      expect(columnJson(mongoString(text))[0]).toBe(JSON.stringify(text));
    }
  );

  it.each(['10', '1.5', 'true', 'null', '', 'Leeds (UK)', '/path/to/file', 'find(1) help'])(
    'leaves the text %s as it is in a mixed column',
    text => {
      const { rows } = documentRows([doc({ v: mongoString(text) }), doc({ v: int('1') })]);
      expect(rows[0].v).toBe(text);
    }
  );

  it('tells a decimal from a long among other numbers', () => {
    expect(
      columnJson(int('1'), decimal('9007199254740993'), long('9007199254740993'), decimal('19.90'))
    ).toEqual([
      '1',
      '{"$numberDecimal":"9007199254740993"}',
      '9007199254740993',
      '{"$numberDecimal":"19.90"}'
    ]);
  });

  it('breaks the lines when it is told where it stands', () => {
    const [row] = documentRows([
      doc({ v: doc({ a: mongoArray([int('1'), id]), b: doc({}) }) })
    ]).rows;
    expect(resultCellJson(row.v, 'object', '  ')).toBe(
      '{\n    "a": [\n      1,\n      {"$oid":"64b7f0f0f0f0f0f0f0f0f0f0"}\n    ],\n    "b": {}\n  }'
    );
  });

  it('leaves plain cells to the host', () => {
    for (const cell of [null, undefined, true, 5]) {
      expect(resultCellJson(cell, 'mixed')).toBeUndefined();
    }
    expect(resultCellJson('Leeds', 'string')).toBeUndefined();
  });
});
