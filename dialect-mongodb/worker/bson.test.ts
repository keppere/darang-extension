import { BSON, Decimal128, Long } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { bsonByteLength } from '@ext/dialect-mongodb/shared/bsonSize';
import { readEjsonObject, writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import { readBson, readBsonFields } from './bsonReader';
import { toBsonDocument, UnwritableValueError } from './bsonWriter';

const EVERY_TYPE = `{
  "int": {"$numberInt":"-5"}, "long": {"$numberLong":"9223372036854775807"},
  "longMin": {"$numberLong":"-9223372036854775808"},
  "one": {"$numberDouble":"1.0"}, "negativeZero": {"$numberDouble":"-0.0"}, "nan": {"$numberDouble":"NaN"},
  "infinity": {"$numberDouble":"-Infinity"}, "tiny": {"$numberDouble":"5e-324"},
  "decimal": {"$numberDecimal":"1.10"}, "decimalNan": {"$numberDecimal":"NaN"},
  "text": "ünï\\u0000cödé 😀", "empty": "", "yes": true, "no": false, "nothing": null,
  "date": {"$date":{"$numberLong":"-1"}}, "farDate": {"$date":{"$numberLong":"9007199254740992"}},
  "oid": {"$oid":"0123456789abcdef01234567"},
  "bytes": {"$binary":{"base64":"aGk=","subType":"00"}}, "old": {"$binary":{"base64":"aGk=","subType":"02"}},
  "uuid": {"$binary":{"base64":"AAECAwQFBgcICQoLDA0ODw==","subType":"04"}},
  "noBytes": {"$binary":{"base64":"","subType":"80"}},
  "regex": {"$regularExpression":{"pattern":"^a/b","options":"im"}},
  "timestamp": {"$timestamp":{"t":4294967295,"i":1}},
  "code": {"$code":"x"}, "scoped": {"$code":"x","$scope":{"b":{"$numberInt":"1"}}},
  "symbol": {"$symbol":"s"}, "min": {"$minKey":1}, "max": {"$maxKey":1},
  "list": [{"$numberInt":"1"},[],{},["a"]],
  "2": "keeps", "1": "its order", "__proto__": {"constructor":"plain"}, "": "no name", "a.b": 1, "$x": "y",
  "escaped": {"$darangObject":[["$oid","text"],["$darangObject",null]]}
}`.replace('"a.b": 1', '"a.b": {"$numberInt":"1"}');

describe('raw BSON', () => {
  it('comes back the same for every type and any key', () => {
    const value = readEjsonObject(EVERY_TYPE);
    const bytes = BSON.serialize(toBsonDocument(value));
    expect(writeEjson(readBson(bytes))).toBe(writeEjson(value));
    expect(bytes.length).toBe(bsonByteLength(value));
  });

  it('reads the old types, which cannot be written', () => {
    // {"u": undefined, "p": DBPointer("a.b", 00…)}
    const pointer = [
      0x0c,
      0x70,
      0,
      4,
      0,
      0,
      0,
      ...Buffer.from('a.b\0'),
      ...Array<number>(12).fill(0)
    ];
    const body = [0x06, 0x75, 0, ...pointer, 0];
    const bytes = Buffer.from([body.length + 4, 0, 0, 0, ...body]);
    const value = readBson(bytes);
    expect(writeEjson(value)).toBe(
      '{"u":{"$undefined":true},"p":{"$dbPointer":{"$ref":"a.b","$id":{"$oid":"000000000000000000000000"}}}}'
    );
    expect(bsonByteLength(value)).toBe(bytes.length);
    expect(() => toBsonDocument(value)).toThrow(UnwritableValueError);
  });

  it('keeps repeated keys when reading and refuses to write them', () => {
    const body = [0x0a, 0x61, 0, 0x08, 0x61, 0, 1, 0];
    const value = readBson(Buffer.from([body.length + 4, 0, 0, 0, ...body]));
    expect(writeEjson(value)).toBe('{"a":null,"a":true}');
    expect(() => toBsonDocument(value)).toThrow('"a" is there twice');
  });

  it('refuses a date it would have to round', () => {
    const value = readEjsonObject('{"d":{"$date":{"$numberLong":"9223372036854775807"}}}');
    expect(() => toBsonDocument(value)).toThrow(UnwritableValueError);
  });

  it('picks single fields and skips every other type without decoding it', () => {
    const bytes = BSON.serialize(toBsonDocument(readEjsonObject(EVERY_TYPE)));
    expect(writeEjson(readBsonFields(bytes, new Set(['escaped', 'yes', 'missing'])))).toBe(
      '{"yes":true,"escaped":{"$darangObject":[["$oid","text"],["$darangObject",null]]}}'
    );
  });

  it('reads from a view into a larger buffer', () => {
    const bytes = BSON.serialize({ a: Long.ONE, b: Decimal128.fromString('2') });
    const padded = Buffer.concat([Buffer.alloc(3, 9), bytes, Buffer.alloc(3, 9)]);
    expect(writeEjson(readBson(padded.subarray(3)))).toBe(
      '{"a":{"$numberLong":"1"},"b":{"$numberDecimal":"2"}}'
    );
  });

  it('drops regular expression options that BSON does not define', () => {
    const body = [0x0b, 0x72, 0, ...Buffer.from('a\0gmi\0'), 0];
    expect(writeEjson(readBson(Buffer.from([body.length + 4, 0, 0, 0, ...body])))).toBe(
      '{"r":{"$regularExpression":{"pattern":"a","options":"im"}}}'
    );
  });

  it.each([
    ['cut short', (bytes: Buffer) => bytes.subarray(0, -3)],
    ['a length past the end', (bytes: Buffer) => (bytes.writeInt32LE(9_999, 0), bytes)],
    ['a negative length', (bytes: Buffer) => (bytes.writeInt32LE(-1, 0), bytes)],
    [
      'a length that does not match',
      (bytes: Buffer) => (bytes.writeInt32LE(bytes.length - 1, 0), bytes)
    ],
    ['an unknown type', (bytes: Buffer) => ((bytes[4] = 0x55), bytes)],
    ['nothing', () => Buffer.alloc(0)]
  ])('refuses %s', (_name, damage) => {
    const bytes = Buffer.from(BSON.serialize({ text: 'hello', n: 1 }));
    expect(() => readBson(damage(bytes))).toThrow('cannot be read');
  });

  it('refuses endless nesting instead of running out of stack', () => {
    let nested: object = {};
    for (let depth = 0; depth < 300; depth++) nested = { a: nested };
    expect(() => readBson(BSON.serialize(nested))).toThrow('cannot be read');
  });
});
