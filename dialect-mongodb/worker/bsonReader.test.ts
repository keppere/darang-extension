import { BSON } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { readBson, toDriverValue } from './bsonReader';
import { mongoValueText, parseTestValue } from './testing/values';

const written = (text: string) =>
  BSON.serialize({ v: toDriverValue(parseTestValue(text)) }, { ignoreUndefined: false });

describe('a value written by the driver and read back', () => {
  it.each([
    '1',
    '1.0',
    '-0.0',
    'NumberLong("-9223372036854775808")',
    'NumberDecimal("1.50")',
    '"é\\u0000x"',
    '[true, null, [], {}]',
    'ISODate("1969-12-31T23:59:59.999Z")',
    'ObjectId("65f000000000000000000001")',
    'BinData(5, "aGk=")',
    'Timestamp({ t: 4294967295, i: 6 })',
    'MinKey()',
    'MaxKey()',
    '{ b: 1, "10": 2, "9": 3, "__proto__": 4 }'
  ])('%s is the same', text => {
    const value = parseTestValue(text);
    expect(mongoValueText(readBson(written(text)))).toBe(`{ v: ${mongoValueText(value)} }`);
  });

  it('keeps a key that is there twice', () => {
    const bytes = BSON.serialize({ a: 1, b: 2 });
    bytes[bytes.indexOf('b'.charCodeAt(0))] = 'a'.charCodeAt(0);
    expect(mongoValueText(readBson(bytes))).toBe('{ a: 1, a: 2 }');
  });
});

it('refuses a document that is cut off or has an unknown type', () => {
  const bytes = written('"text"');
  expect(() => readBson(bytes.subarray(0, 9))).toThrow();
  bytes[4] = 0x55;
  expect(() => readBson(bytes)).toThrow('unknown type');
});
