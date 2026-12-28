import { afterEach, describe, expect, it, vi } from 'vitest';
import { shellText } from '../mongoShellText';
import { objectEntry } from '../mongoValue';
import {
  MAX_BRACKET_DEPTH,
  MAX_SCRIPT_BYTES,
  formatMongoCommand,
  formatMongoScript,
  parseMongoScript,
  type MongoCommand,
  type MongoScriptProblem
} from './index';

function commands(text: string): MongoCommand[] {
  const result = parseMongoScript(text);
  if (!result.ok) throw new Error(`${result.error.message} at ${result.error.start}: ${text}`);
  return result.statements.map(statement => statement.command);
}

function command(text: string): MongoCommand {
  const [only, ...others] = commands(text);
  expect(others).toEqual([]);
  return only;
}

function problem(text: string): MongoScriptProblem {
  const result = parseMongoScript(text);
  if (result.ok) throw new Error(`Accepted: ${text}`);
  return result.error;
}

/** The part of the text an error points at. */
function pointedAt(text: string): string {
  const { start, end } = problem(text);
  return text.slice(start, end);
}

function firstValue(text: string): string {
  const parsed = command(`db.c.insertOne({ v: ${text} })`);
  const value = parsed.kind === 'insertOne' ? objectEntry(parsed.document, 'v') : undefined;
  return value ? shellText(value) : '';
}

/** Each text is also exactly what the formatter writes. */
const FORMATTED = [
  'db.orders.find()',
  'db.orders.find({ status: "paid", total: { $gt: NumberDecimal("100") } }).sort({ createdAt: -1 }).limit(20)',
  'db.orders.find({}, { _id: 0 }).skip(5).hint("a_1").collation({ locale: "en" })',
  'db.orders.find().min({ a: 1 }).max({ a: 9 }).hint({ a: 1 }).maxTimeMS(100).batchSize(5).allowDiskUse(true)',
  'db.orders.find().explain()',
  'db.orders.find({ a: 1 }).limit(1).explain("executionStats")',
  'db.orders.findOne()',
  'db.orders.findOne({ a: 1 }, { b: 1 }, { sort: { a: 1 } })',
  'db.orders.findOne({ a: 1 }, {}, { sort: { a: 1 } })',
  'db.orders.aggregate([{ $group: { _id: "$status", n: { $sum: 1 } } }])',
  'db.orders.aggregate([], { allowDiskUse: true, let: { a: 1 } }).explain()',
  'db.aggregate([{ $currentOp: {} }])',
  'db.orders.countDocuments()',
  'db.orders.countDocuments({ a: 1 }, { limit: 5 })',
  'db.orders.estimatedDocumentCount({ maxTimeMS: 5 })',
  'db.orders.distinct("status")',
  'db.orders.distinct("status", { a: 1 }, { collation: { locale: "en" } })',
  'db.orders.insertOne({ a: 1 })',
  'db.orders.insertMany([{ a: 1 }, { a: 2 }], { ordered: false })',
  'db.orders.updateOne({ a: 1 }, { $set: { b: 1 } }, { upsert: true })',
  'db.orders.updateMany({}, [{ $set: { b: "$a" } }])',
  'db.orders.updateMany({}, { $set: { "a.$[x]": 1 } }, { arrayFilters: [{ x: 1 }] })',
  'db.orders.replaceOne({ a: 1 }, { b: 1 })',
  'db.orders.deleteOne({ a: 1 })',
  'db.orders.deleteMany({})',
  'db.orders.findOneAndUpdate({ a: 1 }, { $inc: { a: 1 } }, { returnDocument: "after" })',
  'db.orders.findOneAndReplace({ a: 1 }, {})',
  'db.orders.findOneAndDelete({ a: 1 }, { sort: { a: 1 } })',
  'db.orders.bulkWrite([{ insertOne: { document: { a: 1 } } }, { deleteMany: { filter: {} } }])',
  'db.orders.bulkWrite([{ updateOne: { filter: {}, update: [{ $set: { a: 1 } }], sort: { a: 1 } } }])',
  'db.orders.createIndex({ a: 1, b: -1 }, { unique: true, name: "x" })',
  'db.orders.createIndexes([{ a: 1 }, { b: "text" }])',
  'db.orders.dropIndex("a_1")',
  'db.orders.dropIndex({ a: 1 })',
  'db.orders.dropIndexes()',
  'db.orders.dropIndexes(["a_1", "b_1"])',
  'db.orders.hideIndex("a_1")',
  'db.orders.unhideIndex("a_1")',
  'db.orders.getIndexes()',
  'db.orders.drop()',
  'db.orders.renameCollection("sales")',
  'db.orders.renameCollection("sales", true)',
  'db.runCommand({ collStats: "orders" })',
  'db.adminCommand({ listDatabases: 1 })',
  'db.getCollectionNames()',
  'db.getCollectionInfos({ name: "a" }, { nameOnly: true })',
  'db.createCollection("logs", { capped: true, size: 1024 })',
  'db.createView("paid", "orders", [{ $match: { status: "paid" } }])',
  'db.dropDatabase()',
  'db.killOp(12)',
  'db.killOp("shard01:12")',
  'db.a.b.c.find()',
  'db.getCollection("my-orders").find()',
  'db.getCollection("stats.find").find()',
  'db.getCollection("constructor").find()'
];

describe('accepted statements', () => {
  it.each(FORMATTED)('%s', text => {
    const parsed = command(text);
    expect(formatMongoCommand(parsed)).toBe(text);
    expect(command(formatMongoCommand(parsed))).toEqual(parsed);
  });

  it.each([
    ['db["my orders"].find()', 'db.getCollection("my orders").find()'],
    ["db.getCollection('orders').find()", 'db.orders.find()'],
    ['db.orders.find({}).toArray()', 'db.orders.find()'],
    ['db.orders.find().pretty()', 'db.orders.find()'],
    ['db.orders.find().limit(1).limit(2)', 'db.orders.find().limit(2)'],
    ['db.orders.find().allowDiskUse()', 'db.orders.find().allowDiskUse(true)'],
    ['db.orders.find({}, {}, { limit: 1 })', 'db.orders.find({}, {}).limit(1)'],
    ['db.orders.explain().find({ a: 1 }).limit(1)', 'db.orders.find({ a: 1 }).limit(1).explain()'],
    [
      'db.orders.explain("executionStats").aggregate([])',
      'db.orders.aggregate([]).explain("executionStats")'
    ],
    ['db.orders.find({ a: 1, }) // paid', 'db.orders.find({ a: 1 })'],
    ['db.orders\n  /* all */ .find(\n)\n', 'db.orders.find()']
  ])('%s is %s', (text, formatted) => {
    expect(formatMongoCommand(command(text))).toBe(formatted);
  });

  it('gives each statement its range, without separators between them', () => {
    const text = '// first\ndb.a.find();\n;\n  db.b.drop()\ndb.c.find()';
    const result = parseMongoScript(text);
    const ranges = result.ok ? result.statements.map(s => text.slice(s.start, s.end)) : [];
    expect(ranges).toEqual(['db.a.find();', 'db.b.drop()', 'db.c.find()']);
  });

  it('accepts no statements at all', () => {
    expect(commands('')).toEqual([]);
    expect(commands('// nothing')).toEqual([]);
  });

  it('formats a script back to the same commands', () => {
    const script = commands(FORMATTED.join('\n'));
    expect(commands(formatMongoScript(script))).toEqual(script);
  });

  it('describes a find for the Documents tab', () => {
    expect(command('db.a.find({ x: 1 }, { y: 1 }).sort({ z: 1 })')).toEqual({
      kind: 'find',
      collection: 'a',
      filter: { kind: 'object', entries: [['x', { kind: 'int', text: '1' }]] },
      options: {
        kind: 'object',
        entries: [
          ['projection', { kind: 'object', entries: [['y', { kind: 'int', text: '1' }]] }],
          ['sort', { kind: 'object', entries: [['z', { kind: 'int', text: '1' }]] }]
        ]
      }
    });
  });
});

describe('values', () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    ['2147483648', '2147483648.0'],
    ['-2147483649', '-2147483649.0'],
    ['1e3', '1000.0'],
    ['.5', '0.5'],
    ['-0', '-0.0'],
    ['NumberInt(5)', '5'],
    ['Int32("5")', '5'],
    ['new NumberLong(5)', 'NumberLong("5")'],
    ['Long("-5")', 'NumberLong("-5")'],
    ['NumberDecimal(1.10)', 'NumberDecimal("1.10")'],
    ['Decimal128("NaN")', 'NumberDecimal("NaN")'],
    ['Double(1)', '1.0'],
    ['Double("-Infinity")', '-Infinity'],
    [`new ObjectId('${'AB'.repeat(12)}')`, `ObjectId("${'ab'.repeat(12)}")`],
    ['ISODate("2026-01-31")', 'ISODate("2026-01-31T00:00:00.000Z")'],
    ['ISODate("2026-01-31T10:00:00")', 'ISODate("2026-01-31T10:00:00.000Z")'],
    ['new Date("2026-01-31T10:00:00.5+02:30")', 'ISODate("2026-01-31T07:30:00.500Z")'],
    ['ISODate("0099-01-01T00:00Z")', 'ISODate("0099-01-01T00:00:00.000Z")'],
    ['new Date(0)', 'ISODate("1970-01-01T00:00:00.000Z")'],
    ['ISODate(ISODate("2026-01-31T10:00:00Z"))', 'ISODate("2026-01-31T10:00:00.000Z")'],
    ['new Date(-1)', 'ISODate("1969-12-31T23:59:59.999Z")'],
    ['UUID("0123456789ABCDEF0123456789abcdef")', 'UUID("01234567-89ab-cdef-0123-456789abcdef")'],
    ["Binary.createFromBase64('aGk=', 0)", 'BinData(0, "aGk=")'],
    ['Timestamp(1, 2)', 'Timestamp({ t: 1, i: 2 })'],
    ['RegExp("a", "i")', '/a/i'],
    ['/a/mi', '/a/im'],
    ['DBRef("c", 1, "d")', '{ $ref: "c", $id: 1, $db: "d" }'],
    ["{ 'a b': 1, 2: 1 }", '{ "a b": 1, "2": 1 }']
  ])('%s is %s', (text, expected) => {
    expect(firstValue(text)).toBe(expected);
  });

  it('reads the current time', () => {
    vi.useFakeTimers({ now: 1000 });
    expect(firstValue('new Date()')).toBe('ISODate("1970-01-01T00:00:01.000Z")');
    expect(firstValue('ISODate()')).toBe('ISODate("1970-01-01T00:00:01.000Z")');
  });

  it.each([
    ['9007199254740993', '9007199254740993', /NumberLong/],
    ['1e999', '1e999', /too large/],
    ['0x10', '0x10', /decimal digits/],
    ['010', '010', /decimal digits/],
    ['1_000', '1_000', /decimal digits/],
    ['NumberDecimal(010)', 'NumberDecimal(010)', /34 digits/],
    ['10n', '10n', /NumberLong/],
    ['1 + 1', '1 + 1', /not run as JavaScript/],
    ['- -1', '-1', /before a number/],
    ['+1', '+1', /not run as JavaScript/],
    ['price', 'price', /Variables/],
    ['`a`', '`a`', /Template strings/],
    ['`${db}`', '`${db}`', /Template strings/],
    ['String.raw`a`', 'String.raw`a`', /not run as JavaScript/],
    ['() => 1', '() => 1', /not run as JavaScript/],
    ['function () {}', 'function () {}', /not run as JavaScript/],
    ['this', 'this', /not run as JavaScript/],
    ['[1, , 2]', '[1, , 2]', /missing/],
    ['[...a]', '...a', /not run as JavaScript/],
    ['{ ...a }', '...a', /Spread/],
    ['{ a }', 'a', /no value/],
    ['{ ["a"]: 1 }', '"a"', /Computed/],
    ['{ get a() { return 1 } }', 'get a() { return 1 }', /Functions/],
    ['{ a() {} }', 'a() {}', /Functions/],
    ['{ a: 1, "a": 2 }', '"a"', /twice/],
    ['ObjectId()', 'ObjectId()', /24 hexadecimal/],
    ['ObjectId("x")', 'ObjectId("x")', /24 hexadecimal/],
    ['ISODate("2026-02-30")', 'ISODate("2026-02-30")', /a date such as/],
    ['ISODate("yesterday")', 'ISODate("yesterday")', /a date such as/],
    ['new Date("2026-01-31T10:00:00")', '"2026-01-31T10:00:00"', /time zone/],
    ['new Date(2026, 1, 1)', 'new Date(2026, 1, 1)', /one date/],
    ['Date()', 'Date()', /without "new" is a text/],
    ['Date("2026-01-31")', 'Date("2026-01-31")', /without "new" is a text/],
    ['new Date(Date.now() - 1)', 'new Date(Date.now() - 1)', /a date in quotes/],
    ['NumberInt(1.5)', 'NumberInt(1.5)', /whole number/],
    ['NumberLong("9223372036854775808")', 'NumberLong("9223372036854775808")', /64-bit/],
    ['BinData(256, "")', 'BinData(256, "")', /Base64/],
    ['Timestamp(-1, 0)', 'Timestamp(-1, 0)', /seconds/],
    ['/a/g', '/a/g', /flags "g"/],
    ['MinKey(1)', 'MinKey(1)', /no arguments/]
  ])('refuses %s', (text, pointed, message) => {
    const script = `db.c.insertOne({ v: ${text} })`;
    expect(problem(script).message).toMatch(message);
    expect(pointedAt(script)).toBe(pointed);
  });
});

describe('attempts to escape the allowlist', () => {
  it.each([
    'db.constructor.constructor("return process")()',
    'db.orders.constructor("return process")',
    'db.orders.find.constructor("return process")()',
    'db.orders["find"]()',
    'db.orders["constructor"]("x")',
    'db["orders"]["find"]()',
    'db[orders].find()',
    'db["a" + "b"].find()',
    'db[`orders`].find()',
    'db.__proto__.find()',
    'db.toString()',
    'db.hasOwnProperty("a")',
    'db.orders.__defineGetter__("a", 1)',
    'db.orders.find().constructor.constructor("x")()',
    'db.orders.find()()',
    'db.orders.find``',
    'db`x`',
    'db?.orders.find()',
    'db.orders?.find()',
    'db.orders.find(...[{}])',
    'db.orders.find({ a: constructor("x") })',
    'db.orders.find({ a: ObjectId.constructor("x") })',
    'db.orders.find({ a: ObjectId["constructor"]("x") })',
    'db.orders.find({ a: Function("return 1")() })',
    'db.orders.find({ a: eval("1") })',
    'db.orders.find({ a: globalThis })',
    'db.orders.find({ a: import("fs") })',
    'db.orders.find({ a: (1, 2) })',
    'db.orders.find(a = {})',
    'db.orders.find(), db.orders.drop()',
    'db = 1',
    'db.orders.x = 1',
    'new db.orders.find()',
    'process.exit()',
    'var x = 1',
    'for (;;) {}',
    'if (true) db.orders.drop()',
    '{ db.orders.drop() }',
    'x: db.orders.drop()',
    'function f() {}',
    'load("x.js")',
    '"use strict"',
    '#!/bin/sh',
    'await db.orders.find()',
    'db',
    'db.orders',
    'db.orders.find',
    'db()'
  ])('refuses %s', text => {
    expect(problem(text).message).not.toBe('');
  });

  it('refuses collection names that once ran commands', () => {
    for (const text of ['db.$cmd.findOne({ drop: "a" })', 'db.getCollection("a.$cmd").findOne()']) {
      expect(problem(text).message).toMatch(/cannot contain "\$"/);
    }
    expect(problem('db.getCollection("").find()').message).toMatch(/empty/);
    expect(problem('db["a\\0"].find()').message).toMatch(/null character/);
    expect(problem('db.a.renameCollection("$cmd")').message).toMatch(/cannot contain/);
    expect(problem('db.createCollection(".a")').message).toMatch(/dot/);
  });
});

describe('errors that help', () => {
  it.each([
    ['use shop', /Open a new query on the other database/],
    ['db.a.find();\nuse shop', /Open a new query on the other database/],
    ['SELECT * FROM orders', /looks like SQL/],
    ['select *\nfrom orders', /looks like SQL/],
    ['db.a.find();\nDELETE FROM orders', /looks like SQL/],
    ['UPDATE orders SET a = 1', /looks like SQL/],
    ['db.orders.find({ a 1 })', /Unexpected token/],
    ['db.orders.find({ status: "paid" ', /ends too early/],
    ['db.orders.find({ status: "paid" }', /ends too early/],
    ['show dbs', /navigator/],
    ['db.orders.count()', /countDocuments/],
    ['db.orders.find().count()', /countDocuments/],
    ['db.orders.remove({})', /deleteMany/],
    ['db.orders.find().forEach(printjson)', /Functions/],
    ['db.getSiblingDB("x").a.find()', /Open a new query on the other database/],
    ['db.orders.find().comment("x")', /sets the comment itself/],
    ['db.orders.aggregate([], { comment: "x" })', /sets the comment itself/],
    ['db.orders.aggregate([], { out: "x" })', /option "out"/],
    ['db.orders.aggregate({ $match: {} })', /as an array/],
    ['db.orders.aggregate([1])', /must be an object/],
    ['db.orders.aggregate([]).sort({ a: 1 })', /result of aggregate/],
    ['db.orders.find().limit(-1)', /zero or more/],
    ['db.orders.find().limit(1.5)', /zero or more/],
    ['db.orders.find().sort("a")', /"sort" must be an object/],
    ['db.orders.find().limit()', /needs a value/],
    ['db.orders.find().limit(1, 2)', /does not take/],
    ['db.orders.find().explain().limit(1)', /come last/],
    ['db.orders.find().explain("all")', /queryPlanner/],
    ['db.orders.explain()', /what to explain/],
    ['db.orders.explain().find().explain()', /cannot be explained/],
    ['db.orders.explain().drop()', /cannot be explained/],
    ['db.orders.find({}, {}, {}, 1)', /does not take/],
    ['db.orders.drop({})', /does not take/],
    ['db.orders.deleteMany()', /needs the filter/],
    ['db.orders.updateOne({}, { a: 1 })', /operators such as \$set/],
    ['db.orders.updateOne({}, { $set: { a: 1 }, a: 1 })', /operators such as \$set/],
    ['db.orders.updateOne({}, {})', /operators such as \$set/],
    ['db.orders.replaceOne({}, { $set: { a: 1 } })', /plain document/],
    ['db.orders.bulkWrite([])', /at least one/],
    ['db.orders.bulkWrite([{ drop: {} }])', /Each operation/],
    ['db.orders.bulkWrite([{ deleteMany: {} }])', /needs "filter"/],
    ['db.orders.bulkWrite([{ updateOne: { filter: {}, update: { a: 1 } } }])', /operators/],
    ['db.orders.bulkWrite([{ deleteMany: { filter: 1 } }])', /"filter" of deleteMany must be/],
    ['db.orders.bulkWrite([{ insertOne: { document: [] } }])', /"document" of insertOne must be/],
    ['db.orders.bulkWrite([{ deleteOne: { filter: {}, colation: {} } }])', /support "colation"/],
    [
      'db.orders.bulkWrite([{ updateOne: { filter: {}, update: { $set: { a: 1 } }, upsert: 1 } }])',
      /"upsert" of updateOne must be true or false/
    ],
    [
      'db.orders.bulkWrite([{ updateMany: { filter: {}, update: { $set: { a: 1 } }, sort: {} } }])',
      /updateMany does not support "sort"/
    ],
    [
      'db.orders.bulkWrite([{ replaceOne: { filter: {}, replacement: { $set: { a: 1 } } } }])',
      /plain document/
    ],
    ['db.orders.find({}, { a: 1 }, { projection: { b: 1 } })', /projection is there twice/],
    ['db.orders.findOne({}, { a: 1 }, { projection: { b: 1 } })', /projection is there twice/],
    ['db.runCommand({ find: "a", comment: "x" })', /sets the comment itself/],
    ['db.adminCommand({ ping: 1, comment: "x" })', /sets the comment itself/],
    ['db.orders.findOneAndDelete({}, { returnDocument: "after" })', /returnDocument/],
    ['db.orders.findOneAndUpdate({}, { $inc: { a: 1 } }, { returnDocument: "x" })', /"before" or/],
    ['db.orders.updateOne({}, { $inc: { a: 1 } }, { constructor: 1 })', /option "constructor"/]
  ])('%s', (text, message) => {
    expect(problem(text).message).toMatch(message);
  });

  it('gives line and column as the editor counts them', () => {
    const text = 'db.a.find();\ndb.b.find({ a: x })';
    expect(problem(text)).toMatchObject({ line: 2, column: 16, start: 28, end: 29 });
    expect(problem('db.a.find({')).toMatchObject({ line: 1, column: 12, start: 11 });
  });
});

describe('limits', () => {
  const nested = (levels: number): string =>
    `db.a.insertOne({ v: ${'['.repeat(levels)}${']'.repeat(levels)} })`;

  it('counts bracket depth before parsing', () => {
    // The call and the document take the first two levels.
    expect(commands(nested(MAX_BRACKET_DEPTH - 2))).toHaveLength(1);
    expect(problem(nested(MAX_BRACKET_DEPTH - 1)).message).toMatch(/more than 200 levels/);
    expect(problem('('.repeat(500_000)).message).toMatch(/more than 200 levels/);
  });

  it('is not misled by brackets in strings, comments and patterns', () => {
    const closing = ')]}'.repeat(200);
    const hidden = `["${closing}", /${'\\)'.repeat(200)}/, /* ${closing} */ `;
    expect(problem(`db.a.insertOne({ v: ${hidden.repeat(300)}`).message).toMatch(/200 levels/);
    expect(commands(`db.a.insertOne({ v: "${'['.repeat(1000)}" })`)).toHaveLength(1);
  });

  it.each([
    ['signs', `db.a.find({ v: ${'- '.repeat(200_000)}1 })`],
    ['negations', '!'.repeat(500_000)],
    ['constructors', 'new '.repeat(200_000)],
    ['arrows', 'a=>'.repeat(200_000)],
    ['conditions', 'a?'.repeat(200_000)],
    ['statements', 'if(a)'.repeat(100_000)]
  ])('survives a long run of %s without brackets', (_name, text) => {
    expect(problem(text).message).not.toBe('');
  });

  it('reads a long chain without recursion', () => {
    expect(problem(`db${'.a'.repeat(100_000)}`).message).toMatch(/Call a method/);
  });

  it('does not compare the named groups of a pattern with each other', () => {
    const startedAt = performance.now();
    const groups = '(?<a>x)|'.repeat(30_000);
    expect(problem(`db.a.find({ v: /${groups}/ })`).message).toMatch(/Duplicate capture group/);
    expect(performance.now() - startedAt).toBeLessThan(1_000);
  });

  it('refuses more than 1 MB, counted in bytes', () => {
    expect(problem(' '.repeat(MAX_SCRIPT_BYTES + 1)).message).toMatch(/1 MB/);
    expect(problem(`// ${'é'.repeat(MAX_SCRIPT_BYTES / 2)}`).message).toMatch(/1 MB/);
    expect(commands(' '.repeat(MAX_SCRIPT_BYTES))).toEqual([]);
  });
});
