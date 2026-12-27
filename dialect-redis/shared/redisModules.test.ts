import { describe, expect, it } from 'vitest';
import { parseValueEdit } from './redisEdits';
import {
  parseJsonPathRequest,
  parseSearchIndexRequest,
  parseSearchListRequest,
  parseSearchQueryRequest,
  REDIS_JSON_MAX_BYTES
} from './redisModules';

const key = Buffer.from('doc').toString('base64');

describe('JSON requests', () => {
  it('keeps the database, key and a JSONPath or legacy path', () => {
    expect(parseJsonPathRequest({ database: 2, key, path: '$.a' })).toEqual({
      database: 2,
      key,
      path: '$.a'
    });
    expect(parseJsonPathRequest({ database: 0, key, path: '.a' }).path).toBe('.a');
  });

  it('refuses a path that is empty, not a path or spans lines', () => {
    for (const path of ['', 'a.b', '$\n.a', 1, undefined, '$'.repeat(2000)]) {
      expect(() => parseJsonPathRequest({ database: 0, key, path })).toThrow(/path/);
    }
  });

  it('requires valid JSON for the value of an edit and what the editor loaded', () => {
    const edit = { kind: 'json.set', path: '$', value: '{"a":1}', expected: '[{}]' };
    expect(parseValueEdit(edit)).toEqual(edit);
    expect(() => parseValueEdit({ ...edit, value: '{a:1}' })).toThrow(/valid JSON/);
    expect(() => parseValueEdit({ ...edit, expected: undefined })).toThrow(/expected/);
  });

  it('refuses a value over the editor limit', () => {
    const value = JSON.stringify('x'.repeat(REDIS_JSON_MAX_BYTES));
    expect(() => parseValueEdit({ kind: 'json.set', path: '$', value, expected: '[]' })).toThrow(
      /at most/
    );
  });
});

describe('Search requests', () => {
  it('only reads indexes in database 0', () => {
    expect(parseSearchIndexRequest({ database: 0, index: 'idx:demo' })).toEqual({
      database: 0,
      index: 'idx:demo'
    });
    expect(() => parseSearchIndexRequest({ database: 1, index: 'idx' })).toThrow(/database 0/);
    expect(() => parseSearchIndexRequest({ database: 0, index: 'two words' })).toThrow(/index/);
    expect(parseSearchListRequest({ database: 4 })).toEqual({ database: 4 });
    expect(() => parseSearchListRequest({ database: -1 })).toThrow(/database/);
  });

  it('takes a query, a page and an order', () => {
    const search = { database: 0, index: 'i', query: '*', offset: 200, count: 200 };
    const sortBy = { field: 'price', direction: 'DESC' };
    expect(parseSearchQueryRequest(search)).toEqual(search);
    expect(parseSearchQueryRequest({ ...search, sortBy })).toEqual({ ...search, sortBy });
    const fields = ['name', 'price'];
    expect(parseSearchQueryRequest({ ...search, fields })).toEqual({ ...search, fields });
    for (const wrong of ['name', [''], [1]]) {
      expect(() => parseSearchQueryRequest({ ...search, fields: wrong })).toThrow(/fields/);
    }
    expect(() => parseSearchQueryRequest({ ...search, query: '' })).toThrow(/query/);
    expect(() => parseSearchQueryRequest({ ...search, offset: -1 })).toThrow(/offset/);
    expect(() => parseSearchQueryRequest({ ...search, count: 0 })).toThrow(/count/);
    expect(() => parseSearchQueryRequest({ ...search, count: 1001 })).toThrow(/count/);
    expect(() => parseSearchQueryRequest({ ...search, sortBy: { field: 'a' } })).toThrow(/sortBy/);
    expect(() => parseSearchQueryRequest({ ...search, sortBy: 'price' })).toThrow(/sortBy/);
  });
});
