import { describe, expect, it } from 'vitest';
import { readModuleFeatures, readSearchIndexInfo } from './RedisAdapter.modules';

describe('readModuleFeatures', () => {
  it('marks a command present when COMMAND INFO describes it and absent when it answers nil', () => {
    const entry = ['json.get', -2, ['readonly'], 1, 1, 1];
    expect(readModuleFeatures([entry, entry, entry, entry, entry, entry, null])).toEqual({
      jsonGet: true,
      jsonSet: true,
      jsonDel: true,
      searchList: true,
      searchInfo: true,
      search: true,
      aggregate: false
    });
    expect(Object.values(readModuleFeatures([null, null]))).not.toContain(true);
    expect(Object.values(readModuleFeatures('ERR'))).not.toContain(true);
  });
});

describe('readSearchIndexInfo', () => {
  it('reads a Redis 8 FT.INFO reply', () => {
    const reply = [
      'index_name',
      'idx:demo',
      'index_definition',
      ['key_type', 'HASH', 'prefixes', ['demo:'], 'default_score', '1'],
      'attributes',
      [
        ['identifier', 'name', 'attribute', 'name', 'type', 'TEXT', 'WEIGHT', '1'],
        ['identifier', '$.age', 'attribute', 'age', 'type', 'NUMERIC']
      ],
      'num_docs',
      '2',
      'hash_indexing_failures',
      '0',
      'percent_indexed',
      '1'
    ];
    expect(readSearchIndexInfo('idx:demo', reply)).toEqual({
      name: 'idx:demo',
      keyType: 'HASH',
      prefixes: ['demo:'],
      fields: [
        { name: 'name', alias: null, type: 'TEXT' },
        { name: '$.age', alias: 'age', type: 'NUMERIC' }
      ],
      numDocs: '2',
      percentIndexed: '1',
      indexingFailures: '0'
    });
  });

  it('reads Valkey Search, which reports its backfill instead of percent_indexed', () => {
    const reply = [
      'index_name',
      'vidx',
      'index_definition',
      ['key_type', 'HASH', 'prefixes', ['v:']],
      'attributes',
      [['identifier', 'vec', 'attribute', 'vec', 'type', 'VECTOR', 'index', ['dimensions', '2']]],
      'num_docs',
      '2',
      'backfill_complete_percent',
      '0.500000'
    ];
    expect(readSearchIndexInfo('vidx', reply)).toMatchObject({
      fields: [{ name: 'vec', alias: null, type: 'VECTOR' }],
      percentIndexed: '0.500000',
      indexingFailures: null
    });
  });
});
