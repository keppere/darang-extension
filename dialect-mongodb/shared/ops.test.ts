import { describe, expect, it } from 'vitest';
import { isMongoOpId, MONGO_REQUEST_PARSERS as parsers } from './ops';

const target = { database: 'shop', collection: 'orders' };

describe('request checks', () => {
  it('keeps what an op knows and drops the rest', () => {
    const req = { ...target, limit: 20, start: { kind: 'skip', skip: 40 }, extra: 1 };
    expect(parsers['mongo.findPage'](req)).toEqual({
      ...target,
      limit: 20,
      start: { kind: 'skip', skip: 40 }
    });
  });

  it.each([
    ['no collection', { database: 'shop', limit: 1 }],
    ['a name with a null character', { ...target, collection: 'a\0b', limit: 1 }],
    ['a filter that is not text', { ...target, limit: 1, filterEjson: { $where: '1' } }],
    ['no limit', target],
    ['a limit too high', { ...target, limit: 5_000 }],
    ['an unknown start', { ...target, limit: 1, start: { kind: 'before' } }]
  ])('refuses a page request with %s', (_what, req) => {
    expect(() => parsers['mongo.findPage'](req)).toThrow(/Invalid MongoDB request/);
  });

  it('keeps the filter and the collation of a count', () => {
    const req = { ...target, filterEjson: '{"a":"red"}', collationEjson: '{"locale":"en"}' };
    expect(parsers['mongo.count'](req)).toEqual(req);
    expect(() => parsers['mongo.count']({ ...req, collationEjson: 1 })).toThrow(
      /Invalid MongoDB request/
    );
  });

  it('reads both kinds of change', () => {
    const fields = { kind: 'fields', edits: [{ kind: 'unset', path: ['a', 0] }] };
    const replace = { kind: 'replace', documentEjson: '{}' };
    const edits = [fields, replace].map(change => ({ loadedEjson: '{}', change }));
    const req = { ...target, edits, allOrNothing: false };
    expect(parsers['mongo.applyEdits'](req)).toEqual(req);
  });

  it.each([
    ['a filter of its own', { kind: 'filter', filterEjson: '{}' }],
    ['a document without text', { kind: 'document' }]
  ])('refuses a delete with %s', (_what, deleteTarget) => {
    const req = { ...target, targets: [deleteTarget], allOrNothing: false };
    expect(() => parsers['mongo.deleteDocuments'](req)).toThrow(/Invalid MongoDB request/);
  });

  it('knows its ops by name only', () => {
    expect(isMongoOpId('mongo.count')).toBe(true);
    expect(isMongoOpId('constructor')).toBe(false);
  });
});
