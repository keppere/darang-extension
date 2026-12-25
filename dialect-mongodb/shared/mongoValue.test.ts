import { describe, expect, it } from 'vitest';
import { bsonByteLength } from './bsonSize';
import {
  RESERVED_KEYS,
  readEjson,
  readEjsonObject,
  sameMongoValue,
  writeEjson
} from './mongoEjson';
import { base64ToHex, decimalValue, doubleValue, hexToBase64, longValue } from './mongoScalars';
import { parseMongoScript } from './mongoScript';
import { prettyShellText, shellText } from './mongoShellText';
import {
  mongoArray,
  mongoObject,
  mongoString,
  objectEntry,
  withEntry,
  type MongoValue
} from './mongoValue';

const HEX = '0123456789abcdef01234567';
const int = (text: string): MongoValue => ({ kind: 'int', text });
const double = (text: string): MongoValue => ({ kind: 'double', text });

/** Reads shell text the way the query mode does. */
function readShell(text: string): MongoValue {
  const result = parseMongoScript(`db.c.insertOne({ v: ${text} })`);
  if (!result.ok) throw new Error(result.error.message);
  const [{ command }] = result.statements;
  const value = command.kind === 'insertOne' ? objectEntry(command.document, 'v') : undefined;
  if (!value) throw new Error('No value');
  return value;
}

/** Name, value, canonical EJSON, shell text. */
const VALUES: [string, MongoValue, string, string][] = [
  ['int', int('1'), '{"$numberInt":"1"}', '1'],
  ['lowest int', int('-2147483648'), '{"$numberInt":"-2147483648"}', '-2147483648'],
  ['double', double('1.5'), '{"$numberDouble":"1.5"}', '1.5'],
  ['whole double', double('1.0'), '{"$numberDouble":"1.0"}', '1.0'],
  ['minus zero', double('-0.0'), '{"$numberDouble":"-0.0"}', '-0.0'],
  ['NaN', double('NaN'), '{"$numberDouble":"NaN"}', 'NaN'],
  ['Infinity', double('Infinity'), '{"$numberDouble":"Infinity"}', 'Infinity'],
  ['-Infinity', double('-Infinity'), '{"$numberDouble":"-Infinity"}', '-Infinity'],
  ['large double', double('1e+21'), '{"$numberDouble":"1e+21"}', '1e+21'],
  ['long', { kind: 'long', text: '1' }, '{"$numberLong":"1"}', 'NumberLong("1")'],
  [
    'highest long',
    { kind: 'long', text: '9223372036854775807' },
    '{"$numberLong":"9223372036854775807"}',
    'NumberLong("9223372036854775807")'
  ],
  [
    'lowest long',
    { kind: 'long', text: '-9223372036854775808' },
    '{"$numberLong":"-9223372036854775808"}',
    'NumberLong("-9223372036854775808")'
  ],
  [
    'decimal',
    { kind: 'decimal', text: '1234567890.123456789012345678901234' },
    '{"$numberDecimal":"1234567890.123456789012345678901234"}',
    'NumberDecimal("1234567890.123456789012345678901234")'
  ],
  [
    'decimal with trailing zeros',
    { kind: 'decimal', text: '1.500E+3' },
    '{"$numberDecimal":"1.500E+3"}',
    'NumberDecimal("1.500E+3")'
  ],
  [
    'string',
    mongoString('a "b"\n\u0000é😀'),
    '"a \\"b\\"\\n\\u0000é😀"',
    '"a \\"b\\"\\n\\u0000é😀"'
  ],
  ['true', { kind: 'bool', value: true }, 'true', 'true'],
  ['false', { kind: 'bool', value: false }, 'false', 'false'],
  ['null', { kind: 'null' }, 'null', 'null'],
  ['undefined', { kind: 'undefined' }, '{"$undefined":true}', 'undefined'],
  ['minKey', { kind: 'minKey' }, '{"$minKey":1}', 'MinKey()'],
  ['maxKey', { kind: 'maxKey' }, '{"$maxKey":1}', 'MaxKey()'],
  [
    'date',
    { kind: 'date', ms: '1767225600123' },
    '{"$date":{"$numberLong":"1767225600123"}}',
    'ISODate("2026-01-01T00:00:00.123Z")'
  ],
  [
    'date before 1970',
    { kind: 'date', ms: '-62135596800000' },
    '{"$date":{"$numberLong":"-62135596800000"}}',
    'ISODate("0001-01-01T00:00:00.000Z")'
  ],
  [
    'date after the year 9999',
    { kind: 'date', ms: '253402300800000' },
    '{"$date":{"$numberLong":"253402300800000"}}',
    'ISODate("+010000-01-01T00:00:00.000Z")'
  ],
  [
    'date beyond a JavaScript Date',
    { kind: 'date', ms: '9223372036854775807' },
    '{"$date":{"$numberLong":"9223372036854775807"}}',
    'new Date(NumberLong("9223372036854775807"))'
  ],
  ['objectId', { kind: 'objectId', hex: HEX }, `{"$oid":"${HEX}"}`, `ObjectId("${HEX}")`],
  [
    'binary',
    { kind: 'binary', base64: 'aGk=', subtype: 128 },
    '{"$binary":{"base64":"aGk=","subType":"80"}}',
    'BinData(128, "aGk=")'
  ],
  [
    'empty binary',
    { kind: 'binary', base64: '', subtype: 0 },
    '{"$binary":{"base64":"","subType":"00"}}',
    'BinData(0, "")'
  ],
  [
    'uuid',
    { kind: 'binary', base64: 'ASNFZ4mrze8BI0VniavN7w==', subtype: 4 },
    '{"$binary":{"base64":"ASNFZ4mrze8BI0VniavN7w==","subType":"04"}}',
    'UUID("01234567-89ab-cdef-0123-456789abcdef")'
  ],
  [
    'regex',
    { kind: 'regex', pattern: '^a\\/b[0-9]+$', options: 'im' },
    '{"$regularExpression":{"pattern":"^a\\\\/b[0-9]+$","options":"im"}}',
    '/^a\\/b[0-9]+$/im'
  ],
  [
    'regex with a bare slash',
    { kind: 'regex', pattern: 'a/b', options: '' },
    '{"$regularExpression":{"pattern":"a/b","options":""}}',
    'BSONRegExp("a/b", "")'
  ],
  [
    'regex JavaScript cannot read',
    { kind: 'regex', pattern: '(?>a)', options: 'x' },
    '{"$regularExpression":{"pattern":"(?>a)","options":"x"}}',
    'BSONRegExp("(?>a)", "x")'
  ],
  [
    'empty regex',
    { kind: 'regex', pattern: '', options: '' },
    '{"$regularExpression":{"pattern":"","options":""}}',
    'BSONRegExp("", "")'
  ],
  [
    'timestamp',
    { kind: 'timestamp', seconds: 4294967295, increment: 1 },
    '{"$timestamp":{"t":4294967295,"i":1}}',
    'Timestamp({ t: 4294967295, i: 1 })'
  ],
  [
    'code',
    { kind: 'code', code: 'return "1"' },
    '{"$code":"return \\"1\\""}',
    'Code("return \\"1\\"")'
  ],
  [
    'code with scope',
    { kind: 'code', code: 'x', scope: mongoObject([['x', int('1')]]) },
    '{"$code":"x","$scope":{"x":{"$numberInt":"1"}}}',
    'Code("x", { x: 1 })'
  ],
  ['symbol', { kind: 'symbol', value: 's' }, '{"$symbol":"s"}', 'BSONSymbol("s")'],
  [
    'dbPointer',
    { kind: 'dbPointer', namespace: 'shop.orders', hex: HEX },
    `{"$dbPointer":{"$ref":"shop.orders","$id":{"$oid":"${HEX}"}}}`,
    `DBPointer("shop.orders", ObjectId("${HEX}"))`
  ],
  ['array', mongoArray([int('1'), mongoArray()]), '[{"$numberInt":"1"},[]]', '[1, []]'],
  ['empty object', mongoObject(), '{}', '{}'],
  [
    'integer-like keys out of order',
    mongoObject([
      ['b', int('1')],
      ['2', int('2')],
      ['1', int('3')],
      ['a', int('4')]
    ]),
    '{"b":{"$numberInt":"1"},"2":{"$numberInt":"2"},"1":{"$numberInt":"3"},"a":{"$numberInt":"4"}}',
    '{ b: 1, "2": 2, "1": 3, a: 4 }'
  ],
  [
    'a key named $oid',
    mongoObject([
      ['$oid', mongoString(HEX)],
      ['a.b', int('1')]
    ]),
    `{"$darangObject":[["$oid","${HEX}"],["a.b",{"$numberInt":"1"}]]}`,
    `{ $oid: "${HEX}", "a.b": 1 }`
  ],
  [
    'a key named like the escape',
    mongoObject([['$darangObject', mongoArray()]]),
    '{"$darangObject":[["$darangObject",[]]]}',
    '{ $darangObject: [] }'
  ],
  [
    'a key named __proto__',
    mongoObject([['__proto__', mongoObject([['constructor', int('1')]])]]),
    '{"__proto__":{"constructor":{"$numberInt":"1"}}}',
    '{ "__proto__": { constructor: 1 } }'
  ],
  [
    'a DBRef and operators, which need no escape',
    mongoObject([
      ['$ref', mongoString('c')],
      ['$id', int('1')],
      ['$gt', int('2')]
    ]),
    '{"$ref":"c","$id":{"$numberInt":"1"},"$gt":{"$numberInt":"2"}}',
    '{ $ref: "c", $id: 1, $gt: 2 }'
  ]
];

describe('every BSON type', () => {
  it.each(VALUES)('%s: EJSON both ways', (_name, value, ejson) => {
    expect(writeEjson(value)).toBe(ejson);
    expect(readEjson(ejson)).toEqual(value);
  });

  it.each(VALUES)('%s: shell text both ways', (_name, value, _ejson, shell) => {
    expect(shellText(value)).toBe(shell);
    expect(readShell(shell)).toEqual(value);
  });

  it('keeps all of them in one document', () => {
    const document = mongoObject(VALUES.map(([name, value]) => [name, value]));
    expect(readEjson(writeEjson(document))).toEqual(document);
    expect(readShell(prettyShellText(document))).toEqual(document);
  });
});

describe('EJSON', () => {
  it.each([...RESERVED_KEYS])('escapes a document with the key %s, at any position', key => {
    const document = mongoObject([
      ['first', int('1')],
      [key, mongoString('x')]
    ]);
    expect(writeEjson(document)).toMatch(/^\{"\$darangObject":/);
    expect(readEjson(writeEjson(document))).toEqual(document);
  });

  it('keeps repeated keys, also in an escaped object', () => {
    const plain = '{"a":true,"a":false}';
    expect(writeEjson(readEjson(plain))).toBe(plain);
    const escaped = '{"$darangObject":[["$oid",true],["$oid",false]]}';
    expect(writeEjson(readEjson(escaped))).toBe(escaped);
  });

  it('does not touch prototypes', () => {
    readEjson('{"__proto__":{"polluted":true}}');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('keeps the text of a double as it came', () => {
    expect(writeEjson(readEjson('{"$numberDouble":"1.50E+2"}'))).toBe(
      '{"$numberDouble":"1.50E+2"}'
    );
  });

  it.each([
    ['a number without its type', '{"a":1}', 5],
    ['a wrapper with another field', `{"$oid":"${HEX}","a":true}`, 0],
    ['a wrapper of the wrong type', '{"a":{"$oid":true}}', 5],
    ['a short ObjectId', '{"$oid":"01"}', 0],
    ['an int out of range', '{"$numberInt":"2147483648"}', 0],
    ['a long out of range', '{"$numberLong":"9223372036854775808"}', 0],
    ['an integer written as -0', '{"$numberInt":"-0"}', 0],
    ['a decimal that would be rounded', `{"$numberDecimal":"${'1'.repeat(35)}"}`, 0],
    ['bad Base64', '{"$binary":{"base64":"a","subType":"00"}}', 0],
    ['an unknown regex option', '{"$regularExpression":{"pattern":"a","options":"g"}}', 0],
    ['a repeated part', '{"$timestamp":{"t":1,"t":2}}', 0],
    ['a broken escape', '{"$darangObject":[["a"]]}', 0],
    ['text after the value', 'true true', 5],
    ['a trailing comma', '[true,]', 6],
    ['an open string', '"abc', 0],
    ['an open string ending in a backslash', '"abc\\"', 0],
    ['a control character in a string', '"a\nb"', 0],
    ['nothing', '', 0]
  ])('refuses %s', (_name, text, offset) => {
    expect(() => readEjson(text)).toThrow(expect.objectContaining({ name: 'EjsonError', offset }));
  });

  it('refuses text nested too deeply instead of overflowing', () => {
    expect(() => readEjson('['.repeat(100_000))).toThrow(/nested too deeply/);
  });

  it('reads 200 levels of escaped objects', () => {
    let value: MongoValue = int('1');
    for (let level = 0; level < 200; level++) value = mongoObject([['$oid', value]]);
    expect(readEjson(writeEjson(value))).toEqual(value);
  });

  it('reads a document only where one is expected', () => {
    expect(readEjsonObject('{}')).toEqual(mongoObject());
    expect(() => readEjsonObject('[]')).toThrow('Expected a document');
  });

  it('compares type, text and field order', () => {
    expect(sameMongoValue(int('1'), int('1'))).toBe(true);
    expect(sameMongoValue(int('1'), double('1.0'))).toBe(false);
    expect(sameMongoValue(undefined, { kind: 'null' })).toBe(false);
    const ab = readEjson('{"a":true,"b":true}');
    expect(sameMongoValue(ab, readEjson('{"b":true,"a":true}'))).toBe(false);
  });
});

describe('scalars', () => {
  it('writes a double so that it cannot be taken for an integer', () => {
    expect([1, -0, 0.1, 1e21, NaN].map(doubleValue)).toEqual(
      ['1.0', '-0.0', '0.1', '1e+21', 'NaN'].map(double)
    );
  });

  it.each(['0', '-0', '.5', '1E+6111', '9.999999999999999999999999999999999E+6144', '1E-6176'])(
    'takes the decimal %s',
    text => expect(decimalValue(text)).toEqual({ kind: 'decimal', text })
  );

  it.each(['', '.', '1e', 'x', '1E+6145', '1E-6177', '0x10', ' 1'])(
    'refuses the decimal "%s"',
    text => expect(decimalValue(text)).toBeUndefined()
  );

  it('refuses a huge integer text without computing it', () => {
    expect(longValue('9'.repeat(1_000_000))).toBeUndefined();
  });

  it('converts between Base64 and hexadecimal', () => {
    for (const text of ['', 'f', 'fo', 'foo', 'foob', '\u00ff\u0000\u00fe']) {
      const hex = Buffer.from(text, 'latin1').toString('hex');
      const base64 = Buffer.from(text, 'latin1').toString('base64');
      expect(hexToBase64(hex)).toBe(base64);
      expect(base64ToHex(base64)).toBe(hex);
    }
  });
});

describe('shell text', () => {
  it('breaks long values over lines and keeps short ones on one', () => {
    const long = mongoString('x'.repeat(60));
    const value = mongoObject([
      ['short', mongoObject([['a', int('1')]])],
      ['long', mongoArray([long, long])]
    ]);
    expect(prettyShellText(value)).toBe(
      `{\n  short: { a: 1 },\n  long: [\n    "${long.kind === 'string' ? long.value : ''}",\n    "${'x'.repeat(60)}"\n  ]\n}`
    );
  });

  it('adds the point to a double that came without one', () => {
    expect(shellText(double('1'))).toBe('1.0');
  });
});

describe('objects', () => {
  it('sets a field in place or at the end', () => {
    const object = mongoObject([
      ['a', int('1')],
      ['b', int('2')]
    ]);
    expect(shellText(withEntry(object, 'a', int('3')))).toBe('{ a: 3, b: 2 }');
    expect(shellText(withEntry(object, 'c', int('3')))).toBe('{ a: 1, b: 2, c: 3 }');
  });
});

describe('BSON size', () => {
  // Lengths from the BSON specification: total, then type byte + name + value per field, then a null byte.
  it.each([
    ['{}', 5],
    ['{"a":{"$numberInt":"1"}}', 12],
    ['{"é":"é"}', 5 + 1 + 3 + 4 + 3],
    ['{"a":[true,null]}', 5 + 3 + (5 + 4 + 3)],
    [`{"a":{"$oid":"${HEX}"}}`, 5 + 3 + 12],
    ['{"a":{"$numberDecimal":"1"}}', 5 + 3 + 16],
    ['{"a":{"$binary":{"base64":"aGk=","subType":"00"}}}', 5 + 3 + 5 + 2],
    ['{"a":{"$binary":{"base64":"aGk=","subType":"02"}}}', 5 + 3 + 5 + 4 + 2],
    ['{"a":{"$regularExpression":{"pattern":"ab","options":"i"}}}', 5 + 3 + 3 + 2],
    ['{"a":{"$code":"x"}}', 5 + 3 + 6],
    ['{"a":{"$code":"x","$scope":{}}}', 5 + 3 + 4 + 6 + 5],
    ['{"a":{"$date":{"$numberLong":"1"}}}', 5 + 3 + 8]
  ])('%s takes %i bytes', (ejson, bytes) => {
    expect(bsonByteLength(readEjson(ejson))).toBe(bytes);
  });
});
