import { describe, expect, it } from 'vitest';
import { completionPlace } from './completionContext';

describe('completionPlace', () => {
  it.each([
    ['', { kind: 'start' }],
    ['d', { kind: 'start' }],
    ['db.', { kind: 'database' }],
    ['db.ord', { kind: 'database' }],
    ['db.orders.', { kind: 'collection', collection: 'orders' }],
    ['db.shop.orders.fi', { kind: 'collection', collection: 'shop.orders' }],
    ['db.getCollection("my orders").', { kind: 'collection', collection: 'my orders' }],
    ['db["my orders"].', { kind: 'collection', collection: 'my orders' }],
    ['db.orders.find({}).', { kind: 'cursor', method: 'find' }],
    ['db.orders.find({}).sort({ a: 1 }).li', { kind: 'cursor', method: 'find' }],
    ['db.a.find();\ndb.', { kind: 'database' }],
    ['db.a.find()\ndb.b.', { kind: 'collection', collection: 'b' }],
    ['other.', undefined],
    ['db.orders.find({ a: "x', undefined],
    ['db.orders.find({ // x', undefined]
  ])('%j', (text, expected) => {
    expect(completionPlace(text)).toEqual(expected);
  });

  it.each([
    ['db.orders.find({ ', 'key', 'find', 0, []],
    ['db.orders.find({ a: 1, ', 'key', 'find', 0, []],
    ['db.orders.find({ total: { $g', 'key', 'find', 0, ['total']],
    ['db.orders.find({ "address.city": ', 'value', 'find', 0, ['address.city']],
    ['db.orders.find({}, { ', 'key', 'find', 1, []],
    ['db.orders.find({}).sort({ ', 'key', 'sort', 0, []],
    ['db.orders.updateOne({ a: 1 }, { $set: { ', 'key', 'updateOne', 1, ['$set']],
    ['db.orders.aggregate([{ ', 'key', 'aggregate', 0, []],
    ['db.orders.aggregate([{ $match: { a: 1 } }, { $group: { ', 'key', 'aggregate', 0, ['$group']],
    ['db.orders.aggregate([{ $group: { _id: "$ci', 'value', 'aggregate', 0, ['$group', '_id']],
    ['db.orders.aggregate([{ $facet: { x: [{ ', 'key', 'aggregate', 0, ['$facet', 'x']]
  ])('inside a call: %j', (text, kind, method, argument, path) => {
    expect(completionPlace(text)).toEqual({ kind, collection: 'orders', method, argument, path });
  });

  it('offers nothing inside a constructor', () => {
    expect(completionPlace('db.orders.find({ _id: ObjectId(')).toBeUndefined();
  });
});
