import { describe, expect, it } from 'vitest';
import { parseCommandInfoReply } from './redisCommandCatalog';
import { classifyRedisCommand, isRedisCommandReadOnly } from './redisCommandClassifier';
import redis8 from './redisCommandInfo.redis8.fixture.json';
import valkey8 from './redisCommandInfo.valkey8.fixture.json';

// `COMMAND INFO` for a fixed command list, recorded under RESP2 from the lab's Redis 8.12.2 and Valkey 8.1.13 (#481).
const servers = [
  { name: 'Redis 8', info: parseCommandInfoReply(redis8.commandInfo) },
  { name: 'Valkey 8', info: parseCommandInfoReply(valkey8.commandInfo) }
];

describe.each(servers)('classifier against recorded $name COMMAND INFO', ({ info }) => {
  it('parses container commands into command|subcommand entries with their own flags', () => {
    expect(info.get('CONFIG|GET')?.flags.has('write')).toBe(false);
    expect(info.get('CONFIG|SET')?.flags.has('write')).toBe(false);
    expect(info.get('OBJECT|ENCODING')?.flags.has('readonly')).toBe(true);
    expect(info.get('XINFO|STREAM')?.flags.has('readonly')).toBe(true);
    expect(info.get('SCRIPT|FLUSH')).toBeDefined();
    expect(info.get('FUNCTION|DELETE')?.flags.has('write')).toBe(true);
  });

  it('allows only readonly, non-write commands and the admin allowlist on a read-only connection', () => {
    const allowed = [
      ['GET', 'k'],
      ['HGETALL', 'h'],
      ['SCAN', '0'],
      ['TTL', 'k'],
      ['OBJECT', 'ENCODING', 'k'],
      ['XINFO', 'STREAM', 's'],
      ['INFO'],
      ['PING'],
      ['ROLE'],
      ['CONFIG', 'GET', 'maxmemory'],
      ['CLIENT', 'LIST'],
      ['SLOWLOG', 'GET'],
      ['MEMORY', 'USAGE', 'k'],
      ['ACL', 'WHOAMI'],
      ['EVAL_RO', 'return 1', '0'],
      ['FCALL_RO', 'f', '0'],
      ['SORT_RO', 'l']
    ];
    for (const args of allowed)
      expect(isRedisCommandReadOnly(args, info), args.join(' ')).toBe(true);

    const refused = [
      ['SET', 'k', 'v'],
      ['DEL', 'k'],
      ['HSET', 'h', 'f', 'v'],
      ['FLUSHDB'],
      ['EXPIRE', 'k', '10'],
      ['PUBLISH', 'c', 'm'],
      ['XACK', 's', 'g', '0-1'],
      ['CONFIG', 'SET', 'maxmemory', '1'],
      ['CLIENT', 'KILL', 'ID', '1'],
      ['SCRIPT', 'FLUSH'],
      ['FUNCTION', 'DELETE', 'lib'],
      ['EVAL', 'return 1', '0'],
      ['FCALL', 'f', '0'],
      ['SORT', 'l', 'STORE', 'out'],
      ['MODULE.UNKNOWN', 'x']
    ];
    for (const args of refused)
      expect(isRedisCommandReadOnly(args, info), args.join(' ')).toBe(false);
  });

  it('asks for confirmation on the curated list, whatever the flags say', () => {
    expect(classifyRedisCommand(['FLUSHALL'], info)).toBe('destructive');
    expect(classifyRedisCommand(['KEYS', '*'], info)).toBe('destructive');
    expect(classifyRedisCommand(['CONFIG', 'SET', 'maxmemory', '1'], info)).toBe('destructive');
    expect(classifyRedisCommand(['CLIENT', 'KILL', 'ID', '1'], info)).toBe('destructive');
    expect(classifyRedisCommand(['SCRIPT', 'FLUSH'], info)).toBe('destructive');
    expect(classifyRedisCommand(['INFO'], info)).toBe('read');
    expect(classifyRedisCommand(['DEL', 'k'], info)).toBe('write');
  });
});
