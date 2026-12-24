import { describe, expect, it } from 'vitest';
import { readEjsonObject } from '@ext/dialect-mongodb/shared/mongoEjson';
import type { MongoObject } from '@ext/dialect-mongodb/shared/mongoValue';
import { idOrder, sortsInMemory, type ListedIndex } from './mongoPaging';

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
    ['_id computed', { projection: doc({ _id: '$name' }) }, undefined]
  ])('%s', (_name, order, expected) => {
    expect(idOrder(order, true)).toBe(expected);
    expect(idOrder(order, false)).toBeUndefined();
  });
});

describe('sortsInMemory', () => {
  const index = (key: object, extra: Partial<ListedIndex> = {}): ListedIndex => ({
    key: doc(key),
    ...extra
  });
  const none = doc({});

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
  ])('%s', (_name, indexes, filter, sort, expected) => {
    expect(sortsInMemory(indexes, doc(filter), doc(sort), undefined)).toBe(expected);
  });

  it('needs an index of the same collation', () => {
    const english = doc({ locale: 'en', strength: 2 });
    const full = doc({ locale: 'en', strength: 2, caseLevel: false });
    const sort = doc({ a: 1 });
    expect(sortsInMemory([index({ a: 1 })], none, sort, english)).toBe(true);
    expect(sortsInMemory([index({ a: 1 }, { collation: full })], none, sort, english)).toBe(false);
    expect(sortsInMemory([index({ a: 1 }, { collation: full })], none, sort, undefined)).toBe(true);
  });
});
