import { describe, it, expect } from 'vitest';
import {
  formatRedisDatabaseList,
  formatRedisServerVersion,
  parseKeyspaceDatabases,
  parseRedisDbIndex,
  parseRedisInfo
} from './redisInfo';

describe('parseRedisInfo', () => {
  it('parses key:value lines and ignores headers and blanks', () => {
    const parsed = parseRedisInfo(
      '# Server\r\nredis_version:8.12.2\r\n\r\n# Keyspace\r\ndb0:keys=3,expires=0,avg_ttl=0\r\n'
    );
    expect(parsed).toEqual({
      redis_version: '8.12.2',
      db0: 'keys=3,expires=0,avg_ttl=0'
    });
  });

  it('accepts LF line endings and RESP3 verbatim strings (txt: prefix and VerbatimString)', () => {
    expect(parseRedisInfo('# Clients\nconnected_clients:4\nblocked_clients:1\n')).toEqual({
      connected_clients: '4',
      blocked_clients: '1'
    });
    expect(parseRedisInfo('txt:# Server\r\nredis_version:8.12.2\r\n')).toEqual({
      redis_version: '8.12.2'
    });
    expect(
      parseRedisInfo({ format: 'txt', value: '# Stats\nkeyspace_hits:10\nkeyspace_misses:2\n' })
    ).toEqual({
      keyspace_hits: '10',
      keyspace_misses: '2'
    });
    expect(
      parseRedisInfo({
        format: 'txt',
        value: new TextEncoder().encode(
          '# Server\r\nserver_name:valkey\r\nvalkey_version:8.1.13\r\n'
        )
      })
    ).toEqual({
      server_name: 'valkey',
      valkey_version: '8.1.13'
    });
  });
});

describe('formatRedisServerVersion', () => {
  it('prefers server_name and its matching version on Valkey 8', () => {
    expect(
      formatRedisServerVersion({
        server_name: 'valkey',
        redis_version: '7.2.4',
        valkey_version: '8.1.13'
      })
    ).toBe('Valkey 8.1.13');
  });

  it('uses Redis + redis_version when server_name is absent', () => {
    expect(formatRedisServerVersion({ redis_version: '8.12.2' })).toBe('Redis 8.12.2');
  });

  it('handles custom server_name with fallback to redis_version', () => {
    expect(formatRedisServerVersion({ server_name: 'dragonfly', redis_version: '7.0.0' })).toBe(
      'Dragonfly 7.0.0'
    );
    expect(formatRedisServerVersion({})).toBe('Redis');
  });
});

describe('parseRedisDbIndex', () => {
  it('parses empty, numeric and dbN forms', () => {
    expect(parseRedisDbIndex(undefined)).toBe(0);
    expect(parseRedisDbIndex('')).toBe(0);
    expect(parseRedisDbIndex('0')).toBe(0);
    expect(parseRedisDbIndex('db0')).toBe(0);
    expect(parseRedisDbIndex('DB12')).toBe(12);
    expect(parseRedisDbIndex('3')).toBe(3);
  });

  it('throws REDIS_INVALID_DB for non-index strings', () => {
    expect(() => parseRedisDbIndex('mydb')).toThrow(/Invalid Redis database/);
    try {
      parseRedisDbIndex('-1');
    } catch (err) {
      expect((err as { code?: string }).code).toBe('REDIS_INVALID_DB');
    }
  });
});

describe('parseKeyspaceDatabases and formatRedisDatabaseList', () => {
  it('uses CONFIG GET databases count when present', () => {
    expect(formatRedisDatabaseList(4, [0, 2])).toEqual(['db0', 'db1', 'db2', 'db3']);
  });

  it('falls back to db0 plus INFO keyspace databases and defaultDb when count is null', () => {
    const ks = parseKeyspaceDatabases({
      db2: 'keys=1,expires=0',
      db10: 'keys=4,expires=0',
      other: 'ignored'
    });
    expect(ks).toEqual([2, 10]);
    expect(formatRedisDatabaseList(null, ks, 0)).toEqual(['db0', 'db2', 'db10']);
    expect(formatRedisDatabaseList(null, [], 5)).toEqual(['db0', 'db5']);
  });
});

describe('parseRedisInfo on a cluster (R13)', () => {
  const node = (port: number, clients: number, keys: number, calls: number, hits: number) =>
    `# Node 127.0.0.1:${port}\r\n# Server\r\nredis_version:7.0.15\r\ntcp_port:${port}\r\n# Clients\r\nconnected_clients:${clients}\r\n` +
    `# Stats\r\nkeyspace_hits:${hits}\r\nkeyspace_misses:1\r\n# Commandstats\r\n` +
    `cmdstat_get:calls=${calls},usec=${calls * 2},usec_per_call=2.00,rejected_calls=0,failed_calls=0\r\n` +
    `# Keyspace\r\ndb0:keys=${keys},expires=1,avg_ttl=${port}\r\n`;

  it('adds the masters counters up into one record', () => {
    const info = parseRedisInfo(
      [node(7000, 2, 100, 10, 5), node(7001, 3, 200, 30, 7), node(7002, 1, 50, 0, 0)].join('\r\n')
    );
    expect(info.redis_version).toBe('7.0.15');
    expect(info.tcp_port).toBe('7000');
    expect(info.connected_clients).toBe('6');
    expect(info.keyspace_hits).toBe('12');
    expect(info.keyspace_misses).toBe('3');
    expect(info.db0).toBe('keys=350,expires=3,avg_ttl=7002');
    expect(info.cmdstat_get).toBe(
      'calls=40,usec=80,usec_per_call=2,rejected_calls=0,failed_calls=0'
    );
  });

  it('reads a single server as before, # lines and all', () => {
    expect(
      parseRedisInfo('# Server\r\nredis_version:8.0.0\r\n# Node is not a header here\r\n')
    ).toEqual({
      redis_version: '8.0.0'
    });
  });
});
