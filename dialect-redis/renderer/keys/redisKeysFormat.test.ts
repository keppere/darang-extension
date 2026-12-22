import { describe, expect, it } from 'vitest';
import type { RedisBytes, RedisValuePage } from '@ext/dialect-redis/shared/redisKeys';
import {
  countLoadedValueEntries,
  decodeBase64Bytes,
  formatRedisByteSize,
  formatRedisHexDump,
  formatRedisTtl,
  mergeRedisValuePage,
  normalizeRedisMatchPattern,
  tryPrettyJson
} from './redisKeysFormat';

const bytesOf = (s: string): RedisBytes => ({
  bytes: Buffer.from(s, 'utf8').toString('base64'),
  display: s,
  isUtf8: true
});

describe('redisKeysFormat', () => {
  it('wraps plain filter words in wildcards and leaves glob patterns intact', () => {
    expect(normalizeRedisMatchPattern('')).toBeUndefined();
    expect(normalizeRedisMatchPattern('   ')).toBeUndefined();
    expect(normalizeRedisMatchPattern('user')).toBe('*user*');
    expect(normalizeRedisMatchPattern('user:*')).toBe('user:*');
    expect(normalizeRedisMatchPattern('k?')).toBe('k?');
    expect(normalizeRedisMatchPattern('k[12]')).toBe('k[12]');
  });

  it('formats PTTL values as human durations', () => {
    expect(formatRedisTtl('-1')).toBe('no expiry');
    expect(formatRedisTtl('-2')).toBe('missing');
    expect(formatRedisTtl('450')).toBe('450 ms');
    expect(formatRedisTtl('12000')).toBe('12 s');
    expect(formatRedisTtl('180000')).toBe('3m');
    expect(formatRedisTtl('185000')).toBe('3m 5s');
    expect(formatRedisTtl('7200000')).toBe('2h');
    expect(formatRedisTtl('90000000')).toBe('1d 1h');
  });

  it('formats byte sizes and null as n/a', () => {
    expect(formatRedisByteSize(null)).toBe('n/a');
    expect(formatRedisByteSize('0')).toBe('0 B');
    expect(formatRedisByteSize('512')).toBe('512 B');
    expect(formatRedisByteSize('2048')).toBe('2.0 KB');
    expect(formatRedisByteSize(String(1024 * 1024))).toBe('1.0 MB');
  });

  it('decodes base64 and formats a hex dump with offset and ASCII', () => {
    const raw = Buffer.from([0x41, 0x42, 0x00, 0xff]);
    const decoded = decodeBase64Bytes(raw.toString('base64'));
    expect(Array.from(decoded)).toEqual([0x41, 0x42, 0x00, 0xff]);
    const dump = formatRedisHexDump(decoded);
    expect(dump).toContain('00000000  41 42 00 ff');
    expect(dump).toContain('|AB..');
    expect(formatRedisHexDump(new Uint8Array(0))).toBe('(empty)');
  });

  it('pretty-prints valid JSON and returns null for non-JSON', () => {
    expect(tryPrettyJson('{"a":1,"b":[2]}')).toBe('{\n  "a": 1,\n  "b": [\n    2\n  ]\n}');
    expect(tryPrettyJson('hello')).toBeNull();
  });

  it('merges paged value responses across Load more calls', () => {
    const first: RedisValuePage = {
      type: 'hash',
      entries: [{ field: bytesOf('a'), value: bytesOf('1') }],
      length: '2',
      nextCursor: '1'
    };
    const second: RedisValuePage = {
      type: 'hash',
      entries: [{ field: bytesOf('b'), value: bytesOf('2') }],
      length: '2',
      nextCursor: null
    };
    const merged = mergeRedisValuePage(first, second);
    expect(merged.type).toBe('hash');
    expect(countLoadedValueEntries(merged)).toBe(2);
    if (merged.type === 'hash') {
      expect(merged.nextCursor).toBeNull();
      expect(merged.entries.map(e => e.field.display)).toEqual(['a', 'b']);
    }
  });
});
