import { describe, expect, it } from 'vitest';
import { checkMongoReadOnlyQuery } from './mongoReadOnly';

describe('checkMongoReadOnlyQuery', () => {
  it.each([
    'db.orders.find({ total: { $gt: 5 } }).sort({ total: -1 })',
    'db.orders.aggregate([{ $match: { a: 1 } }]); db.orders.countDocuments({})',
    'db.runCommand({ ping: 1 })',
    ''
  ])('allows %j', query => {
    expect(checkMongoReadOnlyQuery(query)).toEqual({ allowed: true });
  });

  it.each([
    'db.orders.deleteMany({})',
    'db.orders.find({}); db.orders.drop()',
    'db.orders.aggregate([{ $facet: { a: [{ $match: {} }] } }, { $out: "x" }])',
    'db.orders.find({ $where: "sleep(1000)" })',
    'db.orders.find({ $expr: { $function: { body: "x", args: [], lang: "js" } } })',
    'db.runCommand({ shutdown: 1 })',
    'db.runCommand({ explain: { delete: "orders", deletes: [] } })',
    'db.orders.aggregate([{ $group: { _id: null, n: { $_internalJsReduce: { data: { k: 1, v: 1 }, eval: "function() {}" } } } }])',
    'db.orders.find({',
    'while (true) {}'
  ])('refuses %j and says why', query => {
    const verdict = checkMongoReadOnlyQuery(query);
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toBeTruthy();
  });
});
