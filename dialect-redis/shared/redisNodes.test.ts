import { describe, it, expect } from 'vitest';
import {
  mapRedisNode,
  parseRedisAddressMap,
  parseRedisNode,
  parseRedisNodeList,
  redisNodeKey
} from './redisNodes';

describe('parseRedisNode', () => {
  it('reads host:port, a bare host and bracketed IPv6', () => {
    expect(parseRedisNode('s1.internal:26380', 26379)).toEqual({
      host: 's1.internal',
      port: 26380
    });
    expect(parseRedisNode('s1.internal', 26379)).toEqual({ host: 's1.internal', port: 26379 });
    expect(parseRedisNode('[::1]:6380', 6379)).toEqual({ host: '::1', port: 6380 });
    expect(parseRedisNode('fe80::1', 6379)).toEqual({ host: 'fe80::1', port: 6379 });
  });

  it('refuses ports out of range and text that is not an address', () => {
    expect(parseRedisNode('h:0', 1)).toBeNull();
    expect(parseRedisNode('h:70000', 1)).toBeNull();
    expect(parseRedisNode('h:abc', 1)).toBeNull();
    expect(parseRedisNode('user@h:1', 1)).toBeNull();
    expect(parseRedisNode('http://s1:26379', 1)).toBeNull();
    expect(parseRedisNode('[a b]:1', 1)).toBeNull();
    expect(parseRedisNode('[::1', 1)).toBeNull();
    expect(parseRedisNode('fe80::1]', 1)).toBeNull();
    expect(parseRedisNode('  ', 1)).toBeNull();
  });
});

describe('parseRedisNodeList', () => {
  it('splits on commas, spaces and lines and applies the default port', () => {
    expect(parseRedisNodeList('a:1, b\nc:3', 26379)).toEqual([
      { host: 'a', port: 1 },
      { host: 'b', port: 26379 },
      { host: 'c', port: 3 }
    ]);
    expect(parseRedisNodeList(undefined, 26379)).toEqual([]);
  });

  it('throws a REDIS_CONFIG error naming the bad entry', () => {
    expect(() => parseRedisNodeList('a:1, b:x', 26379)).toThrow(
      expect.objectContaining({ code: 'REDIS_CONFIG', message: expect.stringContaining('"b:x"') })
    );
  });
});

describe('parseRedisAddressMap / mapRedisNode', () => {
  const map = parseRedisAddressMap(
    '172.31.86.10:6379=127.0.0.1:16380\n172.31.86.11:6379 -> 127.0.0.1:16381, [fd00::5]:6379=localhost:16382'
  );

  it('maps announced addresses and passes unknown ones through', () => {
    expect(mapRedisNode({ host: '172.31.86.10', port: 6379 }, map)).toEqual({
      host: '127.0.0.1',
      port: 16380
    });
    expect(mapRedisNode({ host: '172.31.86.11', port: 6379 }, map)).toEqual({
      host: '127.0.0.1',
      port: 16381
    });
    expect(mapRedisNode({ host: 'fd00::5', port: 6379 }, map)).toEqual({
      host: 'localhost',
      port: 16382
    });
    expect(mapRedisNode({ host: '10.0.0.9', port: 6379 }, map)).toEqual({
      host: '10.0.0.9',
      port: 6379
    });
  });

  it('is empty for no text', () => {
    expect(parseRedisAddressMap('').size).toBe(0);
    expect(parseRedisAddressMap(undefined).size).toBe(0);
  });

  it.each([
    '10.0.0.1=127.0.0.1:1',
    '10.0.0.1:6379',
    '10.0.0.1:6379=a:1=b:2',
    '10.0.0.1:6379=:1',
    // A bare IPv6 address has no port, even though it ends in ":1".
    'fe80::1=127.0.0.1:1',
    'http://a:1=127.0.0.1:1'
  ])('refuses %s', entry => {
    expect(() => parseRedisAddressMap(entry)).toThrow(
      expect.objectContaining({ code: 'REDIS_CONFIG' })
    );
  });

  it('keys IPv6 hosts in brackets', () => {
    expect(redisNodeKey({ host: '::1', port: 1 })).toBe('[::1]:1');
    expect(redisNodeKey({ host: 'a', port: 1 })).toBe('a:1');
  });
});
