import { describe, expect, it } from 'vitest';
import {
  explainedCommand,
  explainedQuery,
  FILTERED_WRITES,
  measureRefusal,
  type MongoExplainedQuery
} from './explainOps';
import { formatMongoCommand, parseMongoScript } from './mongoScript';
import { MONGO_REQUEST_PARSERS } from './ops';

function resultOf(text: string) {
  const parsed = parseMongoScript(text);
  if (!parsed.ok) throw new Error(parsed.error.message);
  return explainedQuery(parsed.statements[0].command);
}

function queryOf(text: string): MongoExplainedQuery {
  const result = resultOf(text);
  if (!result.ok) throw new Error(result.reason);
  return result.query;
}

/** What a write takes after its filter. */
function argumentOf(kind: string): string {
  if (/delete/i.test(kind)) return '';
  return /replace/i.test(kind) ? ', { y: 1 }' : ', { $set: { y: 1 } }';
}

const roundTrip = (text: string) =>
  formatMongoCommand(explainedCommand(queryOf(text))).replace(/\s+/g, ' ');

describe('the query to explain', () => {
  it.each([
    'db.a.find({ x: NumberLong("5") }, { x: 1 }).sort({ y: -1 }).limit(5)',
    'db.a.countDocuments({ x: 1 }, { skip: 2 })',
    'db.a.distinct("x", { y: 1 })',
    'db.a.aggregate([{ $match: { x: 1 } }], { allowDiskUse: true })',
    'db.aggregate([{ $currentOp: {} }])'
  ])('%s comes back as it was', text => {
    const parsed = parseMongoScript(text);
    expect(explainedCommand(queryOf(text))).toEqual(parsed.ok && parsed.statements[0].command);
  });

  it('takes the query out of an explain, and a findOne as a find of one', () => {
    expect(roundTrip('db.a.find({ x: 1 }).explain("executionStats")')).toBe('db.a.find({ x: 1 })');
    expect(roundTrip('db.a.findOne({ x: 1 })')).toBe('db.a.find({ x: 1 }).limit(1)');
  });

  it.each([
    ['db.a.updateMany({ x: 1 }, { $set: { y: 2 } }, { hint: "x_1", upsert: true })', 'updateMany'],
    ['db.a.deleteOne({ x: 1 }, { hint: "x_1" })', 'deleteOne'],
    ['db.a.findOneAndReplace({ x: 1 }, { y: 2 }, { hint: "x_1" })', 'findOneAndReplace']
  ])('keeps only the filter of %s', (text, filterOf) => {
    expect(queryOf(text)).toMatchObject({ kind: 'find', filterOf });
    expect(roundTrip(text)).toBe('db.a.find({ x: 1 }).hint("x_1")');
  });

  it.each([
    ['db.a.insertOne({})', /searches for nothing/],
    ['db.a.drop()', /searches for nothing/],
    ['db.runCommand({ find: "a" })', /its own method/]
  ])('says why %s has no plan', (text, reason) => {
    expect(resultOf(text)).toEqual({ ok: false, reason: expect.stringMatching(reason) });
  });

  it('refuses an option that the command does not have', () => {
    const query = { ...queryOf('db.a.aggregate([])'), optionsEjson: '{"out":"b"}' };
    expect(() => explainedCommand(query)).toThrow(/no option "out"/);
  });
});

describe('what may be measured', () => {
  it.each([
    'db.a.find({})',
    'db.a.countDocuments({})',
    'db.a.distinct("x")',
    'db.a.aggregate([{ $group: { _id: 1 } }])',
    'db.a.aggregate([{ $match: { x: { $literal: "$out" } } }])'
  ])('%s', text => {
    expect(measureRefusal(queryOf(text))).toBeUndefined();
  });

  it.each([
    'db.a.aggregate([{ $out: "b" }])',
    'db.a.aggregate([{ $match: {} }, { $merge: { into: "b" } }])',
    'db.a.aggregate([{ $facet: { x: [{ $out: "b" }] } }])',
    'db.a.updateOne({}, { $set: { x: 1 } })',
    'db.a.deleteMany({})'
  ])('not %s', text => {
    expect(measureRefusal(queryOf(text))).toMatch(/Only the plan is shown/);
  });
});

describe('the check of a request', () => {
  const parse = MONGO_REQUEST_PARSERS['mongo.explain'];
  const request = (query: unknown, mode: unknown = 'queryPlanner') => ({
    database: 'shop',
    query,
    mode,
    confirmed: false
  });

  it.each([
    'db.a.find()',
    'db.a.countDocuments({})',
    'db.a.distinct("x")',
    'db.a.aggregate([])',
    'db.aggregate([])',
    ...FILTERED_WRITES.map(kind => `db.a.${kind}({}${argumentOf(kind)})`)
  ])('takes %s', text => {
    const req = request(queryOf(text));
    expect(parse(req)).toEqual(req);
  });

  it.each([
    ['another mode', request(queryOf('db.a.find()'), 'allPlansExecution')],
    ['another kind', request({ ...queryOf('db.a.find()'), kind: 'deleteMany' })],
    ['a filter of something else', request({ ...queryOf('db.a.find()'), filterOf: 'drop' })],
    ['no collection', request({ ...queryOf('db.a.find()'), collection: '' })],
    ['no options', request({ kind: 'aggregate', pipelineEjson: '[]' })]
  ])('refuses %s', (_what, req) => {
    expect(() => parse(req)).toThrow(/Invalid MongoDB request/);
  });
});
