import { describe, expect, it } from 'vitest';
import { explainedQuery } from './explainOps';
import { readExplainPlan, type ExplainPlan } from './explainPlan';
import type { MongoIndex } from './indexOps';
import { hasFixedStart, suggestIndex, type IndexSuggestionInput } from './indexSuggestion';
import { parseMongoScript, type MongoCommand } from './mongoScript';

function commandOf(text: string): MongoCommand {
  const parsed = parseMongoScript(text);
  if (!parsed.ok) throw new Error(`${text}: ${parsed.error.message}`);
  return parsed.statements[0].command;
}

function planOf(reply: string): ExplainPlan {
  const command = commandOf(`db.runCommand(${reply})`);
  if (command.kind !== 'runCommand') throw new Error('Expected a document');
  return readExplainPlan(command.command);
}

const winning = (plan: string) => planOf(`{ queryPlanner: { winningPlan: ${plan} } }`);
const SCAN = winning('{ stage: "COLLSCAN" }');

/** `status:1 at:-1` as the server lists it. */
function indexOn(keys: string, more: Partial<MongoIndex> = {}): MongoIndex {
  const parts = keys.split(' ').map(key => key.split(':'));
  return {
    name: parts.flat().join('_'),
    keys: parts.map(([field, direction]) => ({ field, direction })),
    isUnique: false,
    isSparse: false,
    isHidden: false,
    isBuilding: false,
    ...more
  };
}

const ID_INDEX = indexOn('_id:1', { name: '_id_' });

function suggest(text: string, more: Partial<IndexSuggestionInput> = {}) {
  const result = explainedQuery(commandOf(text));
  if (!result.ok) throw new Error(result.reason);
  return suggestIndex({
    query: result.query,
    plan: SCAN,
    indexes: [ID_INDEX],
    collection: { kind: 'collection', optionsEjson: '{}' },
    ...more
  });
}

function keysFor(text: string, more?: Partial<IndexSuggestionInput>): string {
  const suggestion = suggest(text, more);
  if (suggestion.kind === 'none') return `none: ${suggestion.reason}`;
  return suggestion.keys.map(({ field, kind }) => `${field}:${kind === 'asc' ? 1 : -1}`).join(' ');
}

const find = (filter: string, rest = '') => `db.a.find(${filter})${rest}`;

describe('equality, sort, range', () => {
  it.each([
    [find('{ a: 1 }'), 'a:1'],
    [find('{ at: { $gt: 5 }, a: 1 }'), 'a:1 at:1'],
    [find('{ at: { $gt: 5 }, a: 1 }', '.sort({ n: -1 })'), 'a:1 n:-1 at:1'],
    [find('{ $and: [{ at: { $lt: 5 } }, { a: { $eq: 1 } }] }'), 'a:1 at:1'],
    [find('{ $or: [{ a: 1 }] }'), 'a:1'],
    [find('{ a: null, "b.c": { d: 1 } }'), 'a:1 b.c:1'],
    [find('{}', '.sort({ n: 1, m: -1 })'), 'n:1 m:-1'],
    // The order on a field with one value is no order, and a field takes one place only.
    [find('{ a: 1 }', '.sort({ a: 1, n: 1 })'), 'a:1 n:1'],
    [find('{ n: { $gt: 5 }, a: 1 }', '.sort({ n: 1 })'), 'a:1 n:1'],
    [find('{ a: { $gte: 1, $eq: 3 } }'), 'a:1'],
    [find('{ name: /^Ann/, a: 1 }'), 'a:1 name:1'],
    [find('{ name: { $regex: "^Ann", $options: "s" } }'), 'name:1'],
    ['db.a.countDocuments({ a: 1 })', 'a:1'],
    ['db.a.distinct("city", { a: 1 })', 'a:1 city:1'],
    ['db.a.distinct("city")', 'city:1'],
    ['db.a.distinct("city", { n: { $gt: 1 } })', 'n:1'],
    ['db.a.aggregate([{ $match: { a: 1 } }, { $sort: { n: -1 } }, { $limit: 5 }])', 'a:1 n:-1'],
    ['db.a.aggregate([{ $sort: { n: 1 } }, { $match: { a: 1 } }])', 'a:1 n:1'],
    [
      'db.a.aggregate([{ $match: { a: 1 } }, { $group: { _id: "$b" } }, { $sort: { n: 1 } }])',
      'a:1'
    ],
    ['db.a.updateMany({ a: 1, n: { $gt: 2 } }, { $set: { x: 1 } })', 'a:1 n:1'],
    ['db.a.deleteOne({ a: 1 })', 'a:1']
  ])('%s gets %s', (text, keys) => {
    expect(keysFor(text)).toBe(keys);
  });

  it('puts a list before the order only while the server can merge the scans', () => {
    const list = (length: number) => `[${Array.from({ length }, (_, n) => n).join(', ')}]`;
    const sorted = (length: number) => find(`{ a: { $in: ${list(length)} } }`, '.sort({ n: 1 })');
    expect(keysFor(sorted(1))).toBe('a:1 n:1');
    expect(keysFor(sorted(200))).toBe('a:1 n:1');
    expect(keysFor(sorted(201))).toBe('n:1 a:1');
    expect(keysFor(find(`{ a: { $in: ${list(201)} }, b: { $gt: 1 } }`))).toBe('a:1 b:1');
    const both = `{ a: { $in: ${list(20)} }, b: { $in: ${list(11)} } }`;
    expect(keysFor(find(both, '.sort({ n: 1 })'))).toBe('a:1 n:1 b:1');
  });

  it('says what each key is for', () => {
    const suggestion = suggest(
      find('{ a: 1, b: { $in: [1, 2] }, n: { $gt: 5 } }', '.sort({ s: 1 })')
    );
    expect(suggestion).toMatchObject({
      keys: [{ role: 'equality' }, { role: 'list' }, { role: 'sort' }, { role: 'range' }]
    });
  });
});

describe('parts no key is suggested for', () => {
  it.each([
    ['{ a: 1, b: { $ne: 2 } }', 'b: $ne'],
    ['{ a: 1, b: { $exists: true } }', 'b: $exists'],
    ['{ a: 1, name: /ann/ }', 'name: regular expression'],
    ['{ a: 1, name: /^ann/i }', 'name: regular expression'],
    ['{ a: 1, $where: "true" }', '$where'],
    ['{ a: 1, $expr: { $gt: ["$b", "$c"] } }', '$expr'],
    ['{ a: 1, tags: ["x"] }', 'tags'],
    ['{ a: 1, items: { $elemMatch: { x: 1 } } }', 'items: $elemMatch'],
    ['{ a: 1, "items.0.x": 1 }', 'items.0.x'],
    ['{ a: 1, b: { $in: [/x/] } }', 'b: $in']
  ])('%s: the index is on a, and %s is named', (filter, part) => {
    expect(suggest(find(filter))).toMatchObject({
      keys: [{ field: 'a' }],
      leftOut: [{ part, reason: expect.stringMatching(/\w/) }]
    });
  });

  it.each(['{ b: { $ne: 2 } }', '{ name: /ann/ }', '{ $where: "true" }', '{ tags: ["x"] }'])(
    '%s alone gets no index',
    filter => {
      expect(keysFor(find(filter))).toMatch(/^none: No index would narrow this query/);
    }
  );
});

describe('no suggestion', () => {
  it.each([
    [find('{}'), /reads every document/],
    [find('{ $or: [{ a: 1 }, { b: 1 }] }'), /Each side of an \$or/],
    [find('{ a: 1, $or: [{ c: 1 }, { b: 1 }] }'), /Each side of an \$or/],
    [find('{ $text: { $search: "x" } }'), /text index/],
    [find('{ a: 1, place: { $near: [1, 2] } }'), /2dsphere/],
    [find('{ a: { $someday: 1 } }'), /\$someday/],
    [find('{ a: 1 }', '.hint("b_1")'), /names its index/],
    [find('{ a: 1 }', '.sort({ $natural: 1 })'), /\$natural/],
    [find('{ _id: 5, a: 1 }'), /_id/],
    [find('{ _id: { $gt: 5 } }'), /_id_ starts with the keys/],
    ['db.a.aggregate([{ $unwind: "$x" }, { $match: { a: 1 } }])', /starts with \$unwind/],
    ['db.aggregate([{ $documents: [] }])', /reads no collection/]
  ])('%s', (text, reason) => {
    expect(suggest(text)).toEqual({ kind: 'none', reason: expect.stringMatching(reason) });
  });

  it.each([
    ['view', /no indexes of its own/],
    ['timeseries', /time series/]
  ] as const)('on a %s', (kind, reason) => {
    const collection = { kind, optionsEjson: '{}' };
    expect(keysFor(find('{ a: 1 }'), { collection })).toMatch(reason);
  });

  it('when the plan is fine', () => {
    const plan = winning('{ stage: "FETCH", inputStage: { stage: "IXSCAN" } }');
    expect(keysFor(find('{ a: 1 }'), { plan })).toMatch(/needs no other index/);
  });

  it('when the trouble is not in this collection or not in its order', () => {
    const cursor = '{ $cursor: { queryPlanner: { winningPlan: { stage: "IXSCAN" } } } }';
    const lookup = planOf(
      `{ stages: [${cursor}, { $lookup: { from: "b" }, collectionScans: 1 }] }`
    );
    expect(keysFor(find('{ a: 1 }'), { plan: lookup })).toMatch(/another collection/);
    const sort = planOf(
      `{ stages: [${cursor}, { $group: {} }, { $sort: { sortKey: { n: 1 } } }] }`
    );
    expect(keysFor(find('{ a: 1 }'), { plan: sort })).toMatch(/sorts what it computed/);
  });
});

describe('an index that is needed although one is used', () => {
  it('for a sort in memory, and for reading far more than comes back', () => {
    const plan = winning('{ stage: "SORT", inputStage: { stage: "IXSCAN" } }');
    const indexes = [ID_INDEX, indexOn('a:1')];
    expect(keysFor(find('{ a: 1 }', '.sort({ n: 1 })'), { plan, indexes })).toBe('a:1 n:1');
    const wasteful =
      planOf(`{ queryPlanner: { winningPlan: {} }, executionStats: { executionStages: {
      stage: "FETCH", docsExamined: 5000, nReturned: 1, inputStage: { stage: "IXSCAN" } } } }`);
    expect(keysFor(find('{ a: 1, b: 2 }'), { plan: wasteful, indexes })).toBe('a:1 b:1');
  });
});

describe('indexes that are there', () => {
  const QUERY = find('{ a: 1, b: 2, n: { $gt: 1 } }', '.sort({ s: 1, t: -1 })');

  it.each(['a:1 b:1 s:1 t:-1 n:1', 'b:-1 a:1 s:1 t:-1 n:-1', 'a:1 b:1 s:-1 t:1 n:1 more:1'])(
    'suggests nothing next to %s',
    keys => {
      expect(keysFor(QUERY, { indexes: [indexOn(keys)] })).toMatch(/starts with the keys/);
    }
  );

  it.each(['a:1 b:1', 'a:1 b:1 s:1 t:1 n:1', 'a:1 s:1 t:-1 b:1 n:1', 'a:hashed b:1 s:1 t:-1 n:1'])(
    'does not take %s for it',
    keys => {
      expect(keysFor(QUERY, { indexes: [indexOn(keys)] })).toBe('a:1 b:1 s:1 t:-1 n:1');
    }
  );

  it.each([
    [{ isHidden: true }, /is hidden/],
    [{ isBuilding: true }, /still being built/],
    [{ isSparse: true }, /leaves documents out/],
    [{ partialFilterEjson: '{"a":1}' }, /leaves documents out/]
  ])('says what is wrong with one that cannot serve: %j', (more, reason) => {
    expect(keysFor(find('{ a: 1 }'), { indexes: [indexOn('a:1', more)] })).toMatch(reason);
  });
});

describe('collation', () => {
  const EN = '{"locale":"en","strength":{"$numberInt":"2"}}';
  const LISTED = '{"locale":"en","caseLevel":false,"strength":{"$numberInt":"2"}}';
  const query = find('{ a: 1 }', '.collation({ locale: "en", strength: 2 })');

  it('goes into the suggestion, under a name that is free', () => {
    expect(suggest(query)).toMatchObject({ keys: [{ field: 'a' }], collationEjson: EN });
    const indexes = [indexOn('a:1')];
    expect(suggest(query, { indexes })).toMatchObject({ kind: 'index', name: 'a_1_en' });
  });

  it('has to be that of an index that is there', () => {
    const indexes = [indexOn('a:1', { collationEjson: LISTED })];
    expect(keysFor(query, { indexes })).toMatch(/starts with the keys/);
    expect(keysFor(find('{ a: 1 }'), { indexes })).toBe('a:1');
  });

  it('comes from the collection when the query has none', () => {
    const collection = { kind: 'collection', optionsEjson: `{"collation":${LISTED}}` } as const;
    const indexes = [indexOn('a:1', { collationEjson: LISTED })];
    expect(keysFor(find('{ a: 1 }'), { collection, indexes })).toMatch(/starts with the keys/);
    const suggestion = suggest(find('{ a: 1 }'), { collection });
    expect(suggestion).toMatchObject({ kind: 'index' });
    expect(suggestion).not.toHaveProperty('collationEjson');
    expect(keysFor(find('{ name: /^Ann/ }'), { collection })).toMatch(/has a collation/);
  });
});

describe('regular expressions with a fixed start', () => {
  it.each([
    ['^abc', ''],
    ['^abc.*', 's'],
    ['^ab?', ''],
    ['^A B', ''],
    ['^foo\\.bar', '']
  ])('/%s/%s has one', (pattern, options) => {
    expect(hasFixedStart(pattern, options)).toBe(true);
  });

  it.each([
    ['abc', ''],
    ['^abc', 'i'],
    ['^abc', 'm'],
    ['^abc|def', ''],
    ['^a?', ''],
    ['^a*b', ''],
    ['^', ''],
    ['^.*', ''],
    ['^(abc)', ''],
    ['(?i)^abc', '']
  ])('/%s/%s has none', (pattern, options) => {
    expect(hasFixedStart(pattern, options)).toBe(false);
  });
});
