import { describe, it, expect } from 'vitest';
import { formatRedisBytes, mapRedisReply } from './redisReplyMapper';

const baseOpts = (respVersion: 2 | 3 = 3) => ({
  respVersion,
  sql: 'TEST',
  executionTimeMs: 5
});

describe('redisReplyMapper', () => {
  it('maps nil/null replies to a single (nil) row', () => {
    const res = mapRedisReply(null, ['GET', 'missing'], baseOpts(3));
    expect(res.fields.map(f => f.name)).toEqual(['value']);
    expect(res.rows).toEqual([{ value: '(nil)' }]);
  });

  it('maps scalars including binary bytes, big integers, inf/nan doubles, booleans and verbatim strings', () => {
    expect(mapRedisReply('PONG', ['PING'], baseOpts(3)).rows).toEqual([{ value: 'PONG' }]);
    expect(mapRedisReply(new Uint8Array([0x68, 0x69]), ['GET', 'k'], baseOpts(3)).rows).toEqual([
      { value: 'hi' }
    ]);

    const bin = new Uint8Array([0xff, 0x00, 0x41]);
    expect(formatRedisBytes(bin)).toBe(
      String.fromCharCode(92) + 'xff' + String.fromCharCode(92) + 'x00A'
    );

    expect(mapRedisReply('9007199254740993', ['INCR', 'big'], baseOpts(3)).rows).toEqual([
      { value: '9007199254740993' }
    ]);
    expect(mapRedisReply(Infinity, ['ZSCORE', 'z', 'm'], baseOpts(3)).rows).toEqual([
      { value: 'inf' }
    ]);
    expect(mapRedisReply(-Infinity, ['ZSCORE', 'z', 'm'], baseOpts(3)).rows).toEqual([
      { value: '-inf' }
    ]);
    expect(mapRedisReply(Number.NaN, ['ZSCORE', 'z', 'm'], baseOpts(3)).rows).toEqual([
      { value: 'nan' }
    ]);
    expect(mapRedisReply(true, ['SISMEMBER', 's', 'a'], baseOpts(3)).rows).toEqual([
      { value: 'true' }
    ]);
    expect(
      mapRedisReply({ format: 'txt', value: 'hello verbatim' }, ['INFO'], baseOpts(3)).rows
    ).toEqual([{ value: 'hello verbatim' }]);
  });

  it('maps RESP3 maps and RESP2 pair commands to field/value columns', () => {
    const resp3Map = new Map<unknown, unknown>([
      [new Uint8Array([0x61]), new Uint8Array([0x31])],
      ['b', '2']
    ]);
    const r3 = mapRedisReply(resp3Map, ['HGETALL', 'h'], baseOpts(3));
    expect(r3.fields.map(f => f.name)).toEqual(['field', 'value']);
    expect(r3.rows).toEqual([
      { field: 'a', value: '1' },
      { field: 'b', value: '2' }
    ]);

    const r2 = mapRedisReply(['a', '1', 'b', '2'], ['HGETALL', 'h'], baseOpts(2));
    expect(r2.fields.map(f => f.name)).toEqual(['field', 'value']);
    expect(r2.rows).toEqual([
      { field: 'a', value: '1' },
      { field: 'b', value: '2' }
    ]);

    const cfg2 = mapRedisReply(['maxmemory', '0'], ['CONFIG', 'GET', 'maxmemory'], baseOpts(2));
    expect(cfg2.fields.map(f => f.name)).toEqual(['field', 'value']);
    expect(cfg2.rows).toEqual([{ field: 'maxmemory', value: '0' }]);

    // Ordinary RESP2 arrays stay #, value even when even-length.
    const list2 = mapRedisReply(['x', 'y'], ['LRANGE', 'l', '0', '-1'], baseOpts(2));
    expect(list2.fields.map(f => f.name)).toEqual(['#', 'value']);
    expect(list2.rows).toEqual([
      { '#': '1', value: 'x' },
      { '#': '2', value: 'y' }
    ]);
  });

  it('maps ZRANGE ... WITHSCORES and ZPOPMIN to member/score under both RESP2 and RESP3', () => {
    const r2 = mapRedisReply(
      ['alice', '10', 'bob', '20.5'],
      ['ZRANGE', 'scores', '0', '-1', 'WITHSCORES'],
      baseOpts(2)
    );
    expect(r2.fields.map(f => f.name)).toEqual(['member', 'score']);
    expect(r2.rows).toEqual([
      { member: 'alice', score: '10' },
      { member: 'bob', score: '20.5' }
    ]);

    const r3 = mapRedisReply(
      [
        ['alice', '10'],
        ['bob', 'inf']
      ],
      ['ZRANGE', 'scores', '0', '-1', 'WITHSCORES'],
      baseOpts(3)
    );
    expect(r3.fields.map(f => f.name)).toEqual(['member', 'score']);
    expect(r3.rows).toEqual([
      { member: 'alice', score: '10' },
      { member: 'bob', score: 'inf' }
    ]);
  });

  it('maps arrays, sets and nested structures as JSON text with row cap truncation', () => {
    const setRes = mapRedisReply(new Set(['x', 'y']), ['SMEMBERS', 's'], baseOpts(3));
    expect(setRes.fields.map(f => f.name)).toEqual(['#', 'value']);
    expect(setRes.rows).toEqual([
      { '#': '1', value: 'x' },
      { '#': '2', value: 'y' }
    ]);

    const nested = mapRedisReply(
      [
        ['1-0', ['f1', 'v1']],
        ['2-0', ['f2', 'v2']]
      ],
      ['XRANGE', 'stream', '-', '+'],
      baseOpts(3)
    );
    expect(nested.rows).toEqual([
      { '#': '1', value: '["1-0",["f1","v1"]]' },
      { '#': '2', value: '["2-0",["f2","v2"]]' }
    ]);

    const capped = mapRedisReply(['a', 'b', 'c', 'd'], ['LRANGE', 'l', '0', '-1'], {
      ...baseOpts(3),
      maxRows: 2,
      sessionDatabase: 'db2'
    });
    expect(capped.truncated).toBe(true);
    expect(capped.rows).toHaveLength(2);
    expect(capped.rowCount).toBe(2);
    expect(capped.sessionDatabase).toBe('db2');
    expect(capped.messages?.[0]).toContain('truncated at 2 rows (4 total)');
  });
});

describe('redisReplyMapper FT replies (R11)', () => {
  it('maps FT.SEARCH documents to a key column and one column per field, with the total as a message', () => {
    const res = mapRedisReply(
      [2, 'doc:1', ['name', 'Ann'], 'doc:2', ['age', '40']],
      ['FT.SEARCH', 'idx', '*'],
      baseOpts(2)
    );
    expect(res.fields.map(f => f.name)).toEqual(['key', 'name', 'age']);
    expect(res.rows).toEqual([
      { key: 'doc:1', name: 'Ann', age: null },
      { key: 'doc:2', name: null, age: '40' }
    ]);
    expect(res.messages).toEqual(['2 matching in all.']);
  });

  it('maps FT.AGGREGATE groups and names the cursor to read on from', () => {
    const res = mapRedisReply(
      [[1, ['city', 'Oslo', 'n', '3']], 7],
      ['ft.aggregate', 'idx', '*', 'WITHCURSOR'],
      baseOpts(2)
    );
    expect(res.rows).toEqual([{ city: 'Oslo', n: '3' }]);
    expect(res.messages).toEqual([
      '1 matching in all.',
      'More rows: FT.CURSOR READ with cursor 7.'
    ]);
  });

  it('leaves an FT error or scalar reply to the usual mapping', () => {
    expect(mapRedisReply('OK', ['FT.SEARCH', 'idx'], baseOpts(3)).rows).toEqual([{ value: 'OK' }]);
  });
});
