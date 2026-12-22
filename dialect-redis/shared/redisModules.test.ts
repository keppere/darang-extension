import { describe, expect, it } from 'vitest';
import {
  parseJsonDelRequest,
  parseJsonPathRequest,
  parseJsonSetRequest,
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

  it('requires valid JSON for the value and what the editor loaded', () => {
    expect(
      parseJsonSetRequest({ database: 0, key, path: '$', value: '{"a":1}', expected: '[{}]' })
    ).toMatchObject({
      value: '{"a":1}',
      expected: '[{}]'
    });
    expect(() =>
      parseJsonSetRequest({ database: 0, key, path: '$', value: '{a:1}', expected: '[]' })
    ).toThrow(/valid JSON/);
    expect(() => parseJsonSetRequest({ database: 0, key, path: '$', value: '1' })).toThrow(
      /expected/
    );
    expect(() => parseJsonDelRequest({ database: 0, key, path: '$', expected: 'nope' })).toThrow(
      /expected/
    );
  });

  it('refuses a value over the editor limit', () => {
    const big = JSON.stringify('x'.repeat(REDIS_JSON_MAX_BYTES));
    expect(() =>
      parseJsonSetRequest({ database: 0, key, path: '$', value: big, expected: '[]' })
    ).toThrow(/at most/);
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

  it('takes a mode, a query and split options', () => {
    expect(
      parseSearchQueryRequest({
        database: 0,
        index: 'i',
        mode: 'aggregate',
        query: '*',
        args: ['GROUPBY', '0']
      })
    ).toEqual({ database: 0, index: 'i', mode: 'aggregate', query: '*', args: ['GROUPBY', '0'] });
    expect(() =>
      parseSearchQueryRequest({ database: 0, index: 'i', mode: 'drop', query: '*', args: [] })
    ).toThrow(/mode/);
    expect(() =>
      parseSearchQueryRequest({ database: 0, index: 'i', mode: 'search', query: '', args: [] })
    ).toThrow(/query/);
    expect(() =>
      parseSearchQueryRequest({ database: 0, index: 'i', mode: 'search', query: '*', args: [1] })
    ).toThrow(/args/);
    expect(() =>
      parseSearchQueryRequest({
        database: 0,
        index: 'i',
        mode: 'search',
        query: '*',
        args: Array(65).fill('x')
      })
    ).toThrow(/args/);
  });
});
