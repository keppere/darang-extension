import { describe, expect, it } from 'vitest';
import { guardMongoCommand, storedValueRefusal, type MongoGuardVerdict } from './mongoGuard';
import { parseMongoScript } from './mongoScript';
import { mongoArray, mongoObject, mongoString } from './mongoValue';

function guard(text: string): MongoGuardVerdict {
  const result = parseMongoScript(text);
  if (!result.ok) throw new Error(result.error.message);
  return guardMongoCommand(result.statements[0].command);
}

const READ = { access: 'read', confirm: [] };

describe('reads', () => {
  it.each([
    'db.a.find({ x: 1 }).sort({ x: 1 })',
    'db.a.findOne()',
    'db.a.aggregate([{ $match: {} }, { $lookup: { from: "b", pipeline: [], as: "c" } }])',
    'db.aggregate([{ $currentOp: {} }])',
    'db.a.countDocuments()',
    'db.a.estimatedDocumentCount()',
    'db.a.distinct("x")',
    'db.a.find().explain()',
    'db.a.aggregate([]).explain("executionStats")',
    'db.a.getIndexes()',
    'db.getCollectionNames()',
    'db.getCollectionInfos()',
    'db.runCommand({ find: "a", filter: {} })',
    'db.runCommand({ aggregate: "a", pipeline: [], cursor: {} })',
    'db.runCommand({ explain: { find: "a" }, verbosity: "executionStats" })',
    'db.runCommand({ explain: { aggregate: "a", pipeline: [], cursor: {} } })',
    'db.runCommand({ collStats: "a" })',
    'db.adminCommand({ listDatabases: 1 })',
    'db.adminCommand({ ping: 1 })'
  ])('%s', text => {
    expect(guard(text)).toEqual(READ);
  });
});

describe('writes that need no confirmation', () => {
  it.each([
    'db.a.insertOne({})',
    'db.a.insertMany([{}])',
    'db.a.updateOne({}, { $set: { a: 1 } })',
    'db.a.updateMany({ a: 1 }, { $set: { a: 1 } })',
    'db.a.replaceOne({}, {})',
    'db.a.deleteOne({})',
    'db.a.deleteMany({ a: 1 })',
    'db.a.findOneAndUpdate({}, { $set: { a: 1 } })',
    'db.a.findOneAndReplace({}, {})',
    'db.a.findOneAndDelete({})',
    'db.a.bulkWrite([{ deleteMany: { filter: { a: 1 } } }, { deleteOne: { filter: {} } }])',
    'db.a.createIndex({ a: 1 })',
    'db.a.createIndexes([{ a: 1 }])',
    'db.a.renameCollection("b")',
    'db.createCollection("a")',
    'db.createView("v", "a", [])'
  ])('%s', text => {
    const verdict = guard(text);
    expect(verdict).toMatchObject({ access: 'write', confirm: [] });
    expect(verdict.readOnlyRefusal).toMatch(/read-only connection/);
  });
});

describe('writes that ask first', () => {
  it.each([
    ['db.a.drop()', /deletes the collection "a"/],
    ['db.dropDatabase()', /whole database/],
    ['db.a.dropIndex("x")', /an index/],
    ['db.a.dropIndexes()', /every index/],
    ['db.a.dropIndexes(["x"])', /deletes indexes/],
    ['db.a.hideIndex("x")', /collMod/],
    ['db.a.unhideIndex("x")', /collMod/],
    ['db.a.deleteMany({})', /deletes every document/],
    ['db.a.deleteMany({ $comment: "x" })', /deletes every document/],
    ['db.a.deleteMany({ $and: [{}, { $and: [{}] }] })', /deletes every document/],
    ['db.a.deleteMany({ $or: [{ a: 1 }, {}] })', /deletes every document/],
    ['db.a.deleteMany({ $expr: true })', /deletes every document/],
    ['db.a.deleteMany({ $expr: {} })', /deletes every document/],
    ['db.a.deleteMany({ $expr: { $literal: 1 } })', /deletes every document/],
    ['db.a.deleteMany({ $alwaysTrue: 1 })', /deletes every document/],
    ['db.a.deleteMany({ $nor: [{ $alwaysFalse: 1 }] })', /deletes every document/],
    ['db.a.deleteMany({ _id: { $exists: true } })', /deletes every document/],
    ['db.a.updateMany({}, { $set: { a: 1 } })', /updates every document/],
    ['db.a.bulkWrite([{ deleteMany: { filter: {} } }])', /deletes every document/],
    [
      'db.a.bulkWrite([{ updateMany: { filter: {}, update: { $set: { a: 1 } } } }])',
      /updates every document/
    ],
    ['db.a.renameCollection("b", true)', /deletes the collection "b"/],
    ['db.killOp(1)', /stops an operation/],
    ['db.runCommand({ collMod: "a" })', /"collMod"/],
    ['db.runCommand({ insert: "a", documents: [] })', /"insert"/],
    ['db.adminCommand({ shutdown: 1 })', /"shutdown"/],
    ['db.runCommand({})', /not known to only read/]
  ])('%s', (text, reason) => {
    const verdict = guard(text);
    expect(verdict.access).toBe('write');
    expect(verdict.confirm).toEqual([expect.stringMatching(reason)]);
    expect(verdict.readOnlyRefusal).toMatch(/read-only connection/);
  });
});

describe('runCommand is not a way around', () => {
  it.each([
    'db.runCommand({ drop: "a", find: "a" })',
    'db.runCommand({ $query: { find: "a" } })',
    'db.runCommand({ FIND: "a" })',
    'db.runCommand({ constructor: 1 })',
    'db.runCommand({ explain: { delete: "a", deletes: [] } })',
    'db.runCommand({ explain: { explain: { find: "a" } } })',
    'db.runCommand({ explain: "find" })',
    'db.runCommand({ explain: {} })',
    'db.runCommand({ getMore: NumberLong("1"), collection: "a" })',
    'db.adminCommand({ renameCollection: "x.a", to: "x.b" })',
    'db.adminCommand({ eval: "1" })'
  ])('%s', text => {
    const verdict = guard(text);
    expect(verdict).toMatchObject({ access: 'write', confirm: [expect.any(String)] });
    expect(verdict.readOnlyRefusal).toBeDefined();
  });
});

/** Where a stage or an expression can hide, with `STAGE` for a pipeline. */
const HIDING_PLACES = [
  'db.a.aggregate(STAGE)',
  'db.a.aggregate(STAGE).explain()',
  'db.a.explain("executionStats").aggregate(STAGE)',
  'db.aggregate(STAGE)',
  'db.a.aggregate([{ $facet: { x: STAGE } }])',
  'db.a.aggregate([{ $lookup: { from: "b", as: "c", pipeline: [{ $unionWith: { coll: "d", pipeline: STAGE } }] } }])',
  'db.a.aggregate([{ $match: { $literal: STAGE, x: 1 } }])',
  'db.a.aggregate([], { let: { x: STAGE } })',
  'db.runCommand({ aggregate: "a", pipeline: STAGE, cursor: {} })',
  'db.adminCommand({ aggregate: 1, pipeline: STAGE, cursor: {} })',
  'db.runCommand({ explain: { aggregate: "a", pipeline: STAGE, cursor: {} } })',
  'db.runCommand({ aggregate: "a", pipeline: [{ $facet: { x: STAGE } }], cursor: {} })'
];

describe('$out and $merge at any depth', () => {
  const stages = ['[{ $out: "x" }]', '[{ $match: {} }, { $merge: { into: "x" } }]'];
  it.each(HIDING_PLACES.flatMap(place => stages.map(stage => place.replace('STAGE', stage))))(
    '%s',
    text => {
      const verdict = guard(text);
      expect(verdict.access).toBe('write');
      expect(verdict.confirm).toEqual([expect.stringMatching(/^\$(out|merge) /)]);
      expect(verdict.readOnlyRefusal).toMatch(/^\$(out|merge) cannot run/);
    }
  );
});

describe('operators internal to the server', () => {
  const stage =
    '{ $group: { _id: null, n: { $_internalJsReduce: { data: { k: 1, v: 1 }, eval: "function() {}" } } } }';
  it.each([
    `db.a.aggregate([${stage}])`,
    `db.a.aggregate([{ $facet: { x: [${stage}] } }])`,
    `db.a.aggregate([${stage}]).explain()`,
    `db.runCommand({ aggregate: "a", pipeline: [${stage}], cursor: {} })`,
    'db.a.find({ $expr: { $_internalJsEmit: { this: "$$ROOT", eval: "function() {}" } } })'
  ])('no connection may run %s', text => {
    const verdict = guard(text);
    expect(verdict.refusal).toMatch(/\$_internal/);
    expect(verdict.readOnlyRefusal).toBe(verdict.refusal);
  });
});

describe('an explain that would run a write', () => {
  const OUT = '[{ $match: {} }, { $out: "x" }]';
  it.each([
    `db.a.explain("executionStats").aggregate(${OUT})`,
    `db.a.aggregate(${OUT}).explain("allPlansExecution")`,
    'db.a.aggregate([{ $facet: { y: [{ $merge: "x" }] } }]).explain("executionStats")',
    // Without a verbosity the server runs the command.
    `db.runCommand({ explain: { aggregate: "a", pipeline: ${OUT}, cursor: {} } })`,
    `db.runCommand({ explain: { aggregate: "a", pipeline: ${OUT}, cursor: {} }, verbosity: "executionStats" })`,
    'db.runCommand({ explain: { delete: "a", deletes: [] }, verbosity: "executionStats" })',
    'db.adminCommand({ explain: { update: "a", updates: [] } })'
  ])('no connection may run %s', text => {
    expect(guard(text).refusal).toMatch(/An explain that runs the query cannot be used/);
  });

  it.each([
    `db.a.aggregate(${OUT}).explain()`,
    `db.runCommand({ explain: { aggregate: "a", pipeline: ${OUT}, cursor: {} }, verbosity: "queryPlanner" })`,
    'db.runCommand({ explain: { delete: "a", deletes: [] }, verbosity: "queryPlanner" })',
    'db.a.find().explain("executionStats")',
    'db.runCommand({ explain: { find: "a" } })',
    `db.a.aggregate(${OUT})`
  ])('it says nothing about %s', text => {
    expect(guard(text).refusal).toBeUndefined();
  });
});

describe('server-side JavaScript at any depth', () => {
  const FUNCTION = '[{ $match: { $expr: { $function: { body: "f", args: [], lang: "js" } } } }]';
  it.each([
    ...HIDING_PLACES.map(place => place.replace('STAGE', FUNCTION)),
    'db.a.find({ $where: "sleep(1)" })',
    'db.a.find({ $where: Code("sleep(1)") })',
    'db.a.find({ $or: [{ a: 1 }, { $and: [{ $where: "1" }] }] })',
    'db.a.find({ $where: "1" }).explain()',
    'db.a.find({}, { x: { $function: { body: "f", args: [], lang: "js" } } })',
    'db.a.find({ x: Code("f", { $where: "1" }) })',
    'db.a.findOne({ $where: "1" })',
    'db.a.countDocuments({ $where: "1" })',
    'db.a.distinct("x", { $where: "1" })',
    'db.a.aggregate([{ $group: { _id: 1, x: { $accumulator: {} } } }])',
    'db.getCollectionInfos({ $where: "1" })',
    'db.runCommand({ find: "a", filter: { $where: "1" } })',
    'db.runCommand({ count: "a", query: { $where: "1" } })',
    'db.runCommand({ explain: { find: "a", filter: { $where: "1" } } })'
  ])('%s', text => {
    const verdict = guard(text);
    expect(verdict.access).toBe('read');
    expect(verdict.confirm).toEqual([expect.stringMatching(/JavaScript/)]);
    expect(verdict.readOnlyRefusal).toMatch(/JavaScript/);
  });

  it('asks about it in writes as well', () => {
    for (const text of [
      'db.a.deleteMany({ $where: "1" })',
      'db.a.updateOne({}, [{ $set: { x: { $function: {} } } }])',
      'db.a.bulkWrite([{ deleteOne: { filter: { $where: "1" } } }])',
      'db.createView("v", "a", [{ $match: { $expr: { $function: {} } } }])'
    ]) {
      expect(guard(text)).toMatchObject({
        access: 'write',
        confirm: [expect.stringMatching(/JavaScript/)]
      });
    }
  });

  it('refuses mapReduce, which is also no known read', () => {
    const verdict = guard('db.runCommand({ mapReduce: "a", map: "f", reduce: "g", out: "x" })');
    expect(verdict.access).toBe('write');
    expect(verdict.confirm).toHaveLength(2);
    expect(verdict.readOnlyRefusal).toMatch(/mapReduce/);
  });
});

describe('what is only data', () => {
  it('skips $literal and texts', () => {
    expect(guard('db.a.aggregate([{ $project: { x: { $literal: { $out: "y" } } } }])')).toEqual(
      READ
    );
    expect(guard('db.a.find({ x: "$where" })')).toEqual(READ);
  });
});

describe('a command the parser did not build', () => {
  it('is refused with an option that is not on the list', () => {
    const verdict = guardMongoCommand({
      kind: 'aggregate',
      collection: 'a',
      pipeline: mongoArray(),
      options: mongoObject([['out', mongoString('x')]])
    });
    expect(verdict.access).toBe('write');
    expect(verdict.readOnlyRefusal).toMatch(/"out"/);
  });
});

describe("operators of the server's own", () => {
  it.each([
    'db.a.aggregate([{ $group: { _id: 1, x: { $_internalJsReduce: { data: "$x", eval: "f" } } } }])',
    'db.a.find({ $expr: { $_internalJsEmit: {} } })',
    'db.runCommand({ aggregate: "a", pipeline: [{ $_internalInhibitOptimization: {} }], cursor: {} })'
  ])('are refused on every connection: %s', text => {
    const { refusal, readOnlyRefusal } = guard(text);
    expect(refusal).toContain('$_internal');
    expect(readOnlyRefusal).toBe(refusal);
  });

  it('may not be stored either', () => {
    const stored = mongoObject([['$_internalJsReduce', mongoString('x')]]);
    expect(storedValueRefusal(stored)).toContain('$_internalJsReduce');
  });
});
