import { describe, expect, it } from 'vitest';
import { mongoSuggestions, type MongoNames } from './mongoCompletion';

const names: MongoNames = {
  collections: ['orders', 'my orders'],
  fields: collection => (collection === 'orders' ? ['_id', 'total', 'address.city'] : [])
};

const labels = (text: string) => mongoSuggestions(text, names).map(({ label }) => label);
const insertOf = (text: string, label: string) =>
  mongoSuggestions(text, names).find(suggestion => suggestion.label === label)?.insert;

describe('mongoSuggestions', () => {
  it('offers collections and database methods after db.', () => {
    expect(labels('db.')).toEqual(expect.arrayContaining(['orders', 'my orders', 'runCommand']));
    expect(insertOf('db.', 'my orders')).toBe('getCollection("my orders")');
  });

  it('offers the methods of a collection, then those of its cursor', () => {
    expect(labels('db.orders.')).toEqual(expect.arrayContaining(['find', 'aggregate']));
    expect(labels('db.orders.find({}).')).toEqual(expect.arrayContaining(['sort', 'limit']));
    expect(labels('db.orders.insertOne({}).')).toEqual([]);
  });

  it('offers fields and operators in a filter', () => {
    expect(labels('db.orders.find({ ')).toEqual(
      expect.arrayContaining(['total', 'address.city', '$or'])
    );
    expect(insertOf('db.orders.find({ ', 'address.city')).toBe('"address.city": $0');
    expect(labels('db.orders.find({ total: { ')).toContain('$gte');
    expect(labels('db.orders.find({ total: { ')).not.toContain('total');
  });

  it('offers what fits an update, a sort and the options', () => {
    expect(labels('db.orders.updateOne({}, { ')).toContain('$set');
    expect(labels('db.orders.updateOne({}, { $set: { ')).toContain('total');
    expect(labels('db.orders.updateOne({}, {}, { ')).toContain('upsert');
    expect(labels('db.orders.find({}).sort({ ')).toEqual(['_id', 'total', 'address.city']);
  });

  it('offers stages, then what each stage takes', () => {
    expect(labels('db.orders.aggregate([{ ')).toContain('$match');
    expect(labels('db.orders.aggregate([{ $match: { ')).toContain('total');
    expect(labels('db.orders.aggregate([{ $group: { n: { ')).toContain('$sum');
    expect(labels('db.orders.aggregate([{ $group: { _id: ')).toContain('"$total"');
    expect(labels('db.orders.aggregate([{ $facet: { a: [{ ')).toContain('$match');
  });

  it('keeps a dollar sign from starting a snippet placeholder', () => {
    expect(insertOf('db.orders.aggregate([{ ', '$match')).toBe('\\$match: $0');
  });

  it('offers field paths once a text starts with a dollar sign', () => {
    const paths = ['"$_id"', '"$total"', '"$address.city"'];
    expect(labels('db.orders.aggregate([{ $group: { _id: "$')).toEqual(paths);
    expect(labels('db.orders.aggregate([{ $group: { _id: "$address.ci')).toEqual(paths);
    expect(labels('db.orders.aggregate([{ $group: { _id: "x$')).toEqual([]);
    expect(labels('db.orders.find({ a: "$')).toEqual([]);
  });

  it('offers nothing in a string', () => {
    expect(labels('db.orders.find({ a: "')).toEqual([]);
  });
});
