import { describe, expect, it } from 'vitest';
import { readEjsonObject } from './mongoEjson';
import { MONGO_REQUEST_PARSERS } from './ops';
import { isSearchIndexChanging, readSearchIndex } from './searchIndexOps';

const read = (description: unknown) =>
  readSearchIndex(readEjsonObject(JSON.stringify(description)));

const VECTOR = {
  fields: [{ type: 'vector', path: 'v', numDimensions: { $numberInt: '2' }, similarity: 'cosine' }]
};

describe('readSearchIndex', () => {
  it('reads what a server with details says', () => {
    expect(
      read({
        id: '1',
        name: 'default',
        type: 'search',
        status: 'READY',
        queryable: true,
        latestDefinition: { mappings: { dynamic: true } },
        statusDetail: [{ hostname: 'h', status: 'READY', queryable: true }],
        numDocs: { $numberLong: '12' }
      })
    ).toEqual({
      name: 'default',
      kind: 'search',
      status: 'READY',
      isQueryable: true,
      definitionEjson: '{"mappings":{"dynamic":true}}',
      documentCount: 12
    });
  });

  it('tells the kind from the definition when the server gives no type', () => {
    const index = { name: 'i', status: 'PENDING', queryable: false };
    expect(read({ ...index, latestDefinition: VECTOR }).kind).toBe('vectorSearch');
    expect(read({ ...index, latestDefinition: { mappings: { fields: {} } } }).kind).toBe('search');
    expect(read(index)).toMatchObject({ kind: 'search', definitionEjson: '{}' });
  });

  it('says once why a build failed, wherever the server put it', () => {
    const failed = { status: 'FAILED', message: 'Too many fields.' };
    const index = read({
      name: 'i',
      status: 'FAILED',
      queryable: false,
      statusDetail: [
        failed,
        { status: 'FAILED', stagedIndex: failed, mainIndex: { message: 'Old.' } }
      ]
    });
    expect(index.message).toBe('Too many fields. Old.');
  });
});

it('only a build and a drop are worth reading again', () => {
  const changing = ['PENDING', 'BUILDING', 'READY', 'FAILED', 'STALE', 'DELETING'].filter(status =>
    isSearchIndexChanging({ status })
  );
  expect(changing).toEqual(['PENDING', 'BUILDING', 'DELETING']);
});

describe('requests', () => {
  const request = { database: 'd', collection: 'c', index: 'i', definitionEjson: '{}' };
  const parse = MONGO_REQUEST_PARSERS['mongo.createSearchIndex'];

  it('take the two kinds and nothing else', () => {
    expect(parse({ ...request, kind: 'search', extra: 1 })).toEqual({ ...request, kind: 'search' });
    expect(() => parse({ ...request, kind: 'other' })).toThrow();
    expect(() => parse({ ...request, kind: 'search', index: '' })).toThrow();
    expect(() => parse({ ...request, kind: 'search', definitionEjson: {} })).toThrow();
  });
});
