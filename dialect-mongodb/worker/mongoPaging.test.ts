import type { ExplainNode } from '@ext/dialect-mongodb/shared/explainPlan';
import { describe, expect, it } from 'vitest';
import { readEjsonObject } from '@ext/dialect-mongodb/shared/mongoEjson';
import type { MongoObject } from '@ext/dialect-mongodb/shared/mongoValue';
import {
  idKey,
  idOrder,
  skipSort,
  plannedIndex,
  sortSource,
  type ListedIndex,
  type PageOrder,
  type SkipOrder
} from './mongoPaging';

/** Shorthand: plain numbers become integers. */
function doc(value: object): MongoObject {
  const typed = (item: unknown): unknown => {
    if (typeof item === 'number') return { $numberInt: String(item) };
    if (Array.isArray(item)) return item.map(typed);
    if (typeof item !== 'object' || item === null) return item;
    return Object.fromEntries(Object.entries(item).map(([key, child]) => [key, typed(child)]));
  };
  return readEjsonObject(JSON.stringify(typed(value)));
}

describe('idOrder', () => {
  it.each([
    ['no sort', {}, 1],
    ['_id', { sort: doc({ _id: 1 }) }, 1],
    ['_id, backwards', { sort: doc({ _id: -1 }) }, -1],
    ['another field', { sort: doc({ a: 1 }) }, undefined],
    ['_id among others', { sort: doc({ _id: 1, a: 1 }) }, undefined],
    ['no such direction', { sort: doc({ _id: 2 }) }, undefined],
    ['a collation', { collation: doc({ locale: 'en' }) }, undefined],
    ['some fields', { projection: doc({ a: 1 }) }, 1],
    ['_id kept', { projection: doc({ _id: 1, a: 1 }) }, 1],
    ['_id left out', { projection: doc({ _id: 0 }) }, undefined],
    ['_id left out as false', { projection: doc({ _id: false }) }, undefined],
    ['_id computed', { projection: doc({ _id: '$name' }) }, undefined],
    ['a part of _id', { projection: doc({ '_id.x': 1 }) }, undefined],
    ['a text search', { filter: doc({ $and: [{ $text: { $search: 'x' } }] }) }, undefined],
    ['by distance', { filter: doc({ at: { $near: [1, 2] } }) }, undefined]
  ])('%s', (_name, order, expected) => {
    expect(idOrder(order, true)).toBe(expected);
    expect(idOrder(order, false)).toBeUndefined();
  });
});

describe('skipSort', () => {
  const COLLECTION: SkipOrder = {
    kind: 'collection',
    hasIdIndex: true,
    isSharded: false,
    needsId: false
  };
  const VIEW: SkipOrder = { ...COLLECTION, kind: 'view', hasIdIndex: false };
  const SERIES: SkipOrder = { ...VIEW, kind: 'timeseries', timeField: 'at' };
  const text = doc({ $text: { $search: 'x' } });
  const near = doc({ at: { $near: [1, 2] } });

  it.each<[string, PageOrder, SkipOrder, object | undefined]>([
    ['nothing asked for', {}, COLLECTION, { _id: 1 }],
    ['another collation', { collation: doc({ locale: 'en' }) }, COLLECTION, undefined],
    [
      'another collation, over shards',
      { collation: doc({ locale: 'en' }) },
      { ...COLLECTION, isSharded: true },
      { _id: 1 }
    ],
    ['a time series over shards', {}, { ...SERIES, isSharded: true }, { at: 1, _id: 1 }],
    ['no index on _id', {}, { ...COLLECTION, hasIdIndex: false }, undefined],
    ['a view', {}, VIEW, { _id: 1 }],
    ['a time series', {}, SERIES, { at: 1 }],
    ['a text search', { filter: text }, COLLECTION, { _id: 1 }],
    ['the nearest', { filter: near }, COLLECTION, undefined],
    ['an index on the field', { sort: doc({ a: 1 }) }, COLLECTION, { a: 1 }],
    [
      'a sort in memory',
      { sort: doc({ a: -1 }) },
      { ...COLLECTION, needsId: true },
      { a: -1, _id: 1 }
    ],
    ['a sorted view', { sort: doc({ a: 1 }) }, VIEW, { a: 1, _id: 1 }],
    ['_id already in it', { sort: doc({ a: 1, _id: -1 }) }, VIEW, { a: 1, _id: -1 }],
    ['the natural order', { sort: doc({ $natural: -1 }) }, VIEW, { $natural: -1 }],
    ['a series by time', { sort: doc({ at: -1 }) }, SERIES, { at: -1 }],
    ['a series by value', { sort: doc({ a: 1 }) }, SERIES, { a: 1, _id: 1 }]
  ])('%s', (_name, order, how, expected) => {
    expect(skipSort(order, how)).toEqual(expected && doc(expected));
  });
});

describe('idKey', () => {
  const key = (value: object) => idKey(readEjsonObject(JSON.stringify({ value })).entries[0][1]);

  it('is the same for numbers of the same value, also inside an object', () => {
    const tens = [
      { $numberInt: '10' },
      { $numberLong: '10' },
      { $numberDouble: '10.0' },
      { $numberDecimal: '1.00E+1' }
    ];
    expect(new Set(tens.map(key)).size).toBe(1);
    expect(new Set(tens.map(ten => key({ a: 'x', b: ten }))).size).toBe(1);
    const half = key({ $numberDouble: '-0.5' });
    expect(key({ $numberDecimal: '-0.50' })).toBe(half);
    expect(key({ $numberDouble: '-0.0' })).toBe(key({ $numberInt: '0' }));
    expect(key({ $numberDecimal: 'NaN' })).toBe(key({ $numberDouble: 'NaN' }));
    expect(key({ $numberDecimal: '-Infinity' })).toBe(key({ $numberDouble: '-Infinity' }));
  });

  it('keeps apart what only looks the same', () => {
    const different = [
      { $numberDouble: '0.1' },
      { $numberDecimal: '0.1' },
      { $numberLong: '9007199254740993' },
      { $numberDouble: '9007199254740992.0' },
      { a: { $numberInt: '1' }, b: { $numberInt: '2' } },
      { b: { $numberInt: '2' }, a: { $numberInt: '1' } }
    ];
    expect(new Set(different.map(key)).size).toBe(different.length);
    expect(idKey({ kind: 'string', value: '1' })).not.toBe(key({ $numberInt: '1' }));
  });
});

describe('plannedIndex', () => {
  const node = (stage: string, more: Partial<ExplainNode> = {}): ExplainNode => ({
    stage,
    facts: [],
    indexBounds: [],
    flags: [],
    children: [],
    ...more
  });
  const planOf = (root: ExplainNode) => ({ root, executed: false, flags: [], rejectedPlans: [] });
  const scan = (indexName: string) => node('FETCH', { children: [node('IXSCAN', { indexName })] });

  it('is the one index that the documents come from in order', () => {
    expect(plannedIndex(planOf(node('LIMIT', { children: [scan('a_1')] })))).toBe('a_1');
    const shards = node('SHARD_MERGE_SORT', { children: [scan('a_1'), scan('a_1')] });
    expect(plannedIndex(planOf(shards))).toBe('a_1');
  });

  it('is nothing when the server sorts, reads no index, or not the same one on every shard', () => {
    expect(plannedIndex(planOf(node('SORT', { children: [scan('b_1')] })))).toBeUndefined();
    expect(plannedIndex(planOf(node('COLLSCAN')))).toBeUndefined();
    const oneSorts = node('SHARD_MERGE_SORT', {
      children: [scan('a_1'), node('SORT', { children: [scan('b_1')] })]
    });
    expect(plannedIndex(planOf(oneSorts))).toBeUndefined();
    const shards = node('SHARD_MERGE_SORT', { children: [scan('a_1'), scan('a_1_b_1')] });
    expect(plannedIndex(planOf(shards))).toBeUndefined();
  });
});

describe('sortSource', () => {
  const index = (key: object, extra: Partial<ListedIndex> = {}): ListedIndex => ({
    name: Object.keys(key).join('_'),
    key: doc(key),
    ...extra
  });
  const byA = { sort: doc({ a: 1 }) };
  const inMemory = { needsId: true, sortsInMemory: true, hasNewOrder: false };
  const from = (hint: string) => ({
    hint,
    needsId: false,
    sortsInMemory: false,
    hasNewOrder: false
  });

  it('keeps every page on the index the first one came from', () => {
    const both = [index({ a: 1, b: 1 }), index({ a: 1 })];
    expect(sortSource(both, byA, undefined)).toEqual(from('a_b'));
    const later = { kind: 'skip', skip: 50, index: 'a' } as const;
    expect(sortSource(both, byA, later)).toEqual(from('a'));
  });

  it('says that the order is new when that index is gone, hidden or another one', () => {
    const later = { kind: 'skip', skip: 50, index: 'a' } as const;
    expect(sortSource([index({ a: 1, b: 1 })], byA, later)).toEqual({
      ...from('a_b'),
      hasNewOrder: true
    });
    const isNew = { needsId: true, sortsInMemory: true, hasNewOrder: true };
    expect(sortSource([], byA, later)).toEqual(isNew);
    expect(sortSource([index({ a: 1 }, { isHidden: true })], byA, later)).toEqual(isNew);
    expect(sortSource([index({ b: 1 }, { name: 'a' })], byA, later)).toEqual(isNew);
  });

  it('goes on in the exact order when an index was made meanwhile', () => {
    expect(sortSource([index({ a: 1 })], byA, { kind: 'skip', skip: 50 })).toEqual({
      ...inMemory,
      sortsInMemory: false
    });
  });

  it('sorts exactly when the indexes cannot be listed', () => {
    expect(sortSource(undefined, byA, undefined)).toEqual(inMemory);
  });

  it('gives no hint with a search, or when _id makes the order exact', () => {
    const near = { filter: doc({ at: { $near: [1, 2] } }), ...byA };
    expect(sortSource([index({ a: 1 })], near, undefined)).toEqual(inMemory);
    const exact = { sort: doc({ a: 1, _id: 1 }) };
    const inPlace = { needsId: false, sortsInMemory: false, hasNewOrder: false };
    expect(sortSource([index({ a: 1, _id: 1 })], exact, undefined)).toEqual(inPlace);
  });

  it.each<[string, ListedIndex[], object, object, boolean]>([
    ['no index', [index({ _id: 1 })], {}, { a: 1 }, true],
    ['the index', [index({ a: 1 })], {}, { a: 1 }, false],
    ['the index backwards', [index({ a: 1, b: -1 })], {}, { a: -1, b: 1 }, false],
    ['the start of an index', [index({ a: 1, b: 1 })], {}, { a: 1 }, false],
    ['the end of an index', [index({ a: 1, b: 1 })], {}, { b: 1 }, true],
    ['the end, with the start pinned', [index({ a: 1, b: 1 })], { a: 5 }, { b: 1 }, false],
    ['pinned with $eq', [index({ a: 1, b: 1 })], { a: { $eq: 5 } }, { b: 1 }, false],
    ['a range does not pin', [index({ a: 1, b: 1 })], { a: { $gt: 5 } }, { b: 1 }, true],
    ['mixed directions', [index({ a: 1, b: 1 })], {}, { a: 1, b: -1 }, true],
    ['more than the index has', [index({ a: 1 })], {}, { a: 1, b: 1 }, true],
    ['a text index', [index({ a: 'text' })], {}, { a: 1 }, true],
    ['a hidden index', [index({ a: 1 }, { isHidden: true })], {}, { a: 1 }, true],
    ['a sparse index', [index({ a: 1 }, { isSparse: true })], {}, { a: 1 }, true],
    ['a partial index', [index({ a: 1 }, { isPartial: true })], {}, { a: 1 }, true],
    ['a text score', [index({ a: 1 })], {}, { a: { $meta: 'textScore' } }, true],
    ['the natural order', [], {}, { $natural: -1 }, false],
    ['no sort', [], {}, {}, false]
  ])('knows whether it sorts in memory: %s', (_name, indexes, filter, sort, expected) => {
    const order = { filter: doc(filter), sort: doc(sort) };
    expect(sortSource(indexes, order, undefined).sortsInMemory).toBe(expected);
  });

  it('needs an index of the same collation', () => {
    const english = doc({ locale: 'en', strength: 2 });
    const full = doc({ locale: 'en', strength: 2, caseLevel: false });
    const inEnglish = { ...byA, collation: english };
    const englishIndex = index({ a: 1 }, { collation: full });
    expect(sortSource([index({ a: 1 })], inEnglish, undefined)).toEqual(inMemory);
    expect(sortSource([englishIndex], inEnglish, undefined)).toEqual(from('a'));
    expect(sortSource([englishIndex], byA, undefined)).toEqual(inMemory);
  });
});
