import { describe, expect, it } from 'vitest';
import { mapRedisReply } from './redisReplyMapper';
import {
  REDIS_THROUGHPUT_GROUPS,
  formatRedisBytesHuman,
  parseRedisAiCommandStats,
  parseRedisAiRunning,
  parseRedisClientList,
  parseRedisCommandStats,
  parseRedisConnectionStats,
  parseRedisIndexReadRatio,
  parseRedisKeyspace,
  parseRedisLatencyLatest,
  parseRedisMemoryStats,
  parseRedisRunningQueries,
  parseRedisSlowlog,
  parseRedisThroughput,
  validateRedisClientId
} from './redisTelemetry';

describe('redisTelemetry', () => {
  describe('parseRedisConnectionStats', () => {
    it('reads connected_clients and blocked_clients from INFO clients rows', () => {
      const raw = '# Clients\r\nconnected_clients:14\r\nblocked_clients:2\r\n';
      expect(parseRedisConnectionStats([{ value: raw }])).toEqual({
        connected: 14,
        active: 2
      });
    });

    it('accepts RESP3 verbatim string payloads and defaults missing/NaN values to 0', () => {
      expect(
        parseRedisConnectionStats([
          { value: 'txt:# Clients\nconnected_clients:7\nblocked_clients:notanumber\n' }
        ])
      ).toEqual({ connected: 7, active: 0 });
      expect(
        parseRedisConnectionStats([
          {
            value: {
              format: 'txt',
              value: '# Clients\r\nconnected_clients:3\r\nblocked_clients:1\r\n'
            }
          }
        ])
      ).toEqual({ connected: 3, active: 1 });
      expect(parseRedisConnectionStats([])).toEqual({ connected: 0, active: 0 });
      expect(parseRedisConnectionStats([{ value: '(nil)' }])).toEqual({ connected: 0, active: 0 });
    });
  });

  describe('parseRedisIndexReadRatio', () => {
    it('computes keyspace hit ratio percentage and returns 100 when both counters are 0', () => {
      expect(
        parseRedisIndexReadRatio([
          { value: '# Stats\r\nkeyspace_hits:75\r\nkeyspace_misses:25\r\n' }
        ])
      ).toBe(75);
      expect(
        parseRedisIndexReadRatio([{ value: '# Stats\nkeyspace_hits:0\nkeyspace_misses:0\n' }])
      ).toBe(100);
      expect(parseRedisIndexReadRatio([])).toBe(100);
    });
  });

  describe('parseRedisCommandStats and parseRedisThroughput', () => {
    it('classifies commands using REDIS_THROUGHPUT_GROUPS and the static read-only catalog', () => {
      const raw = [
        '# Commandstats',
        'cmdstat_get:calls=10,usec=50,usec_per_call=5.00,rejected_calls=0,failed_calls=0',
        'cmdstat_mget:calls=5,usec=25,usec_per_call=5.00',
        'cmdstat_set:calls=4,usec=20,usec_per_call=5.00',
        'cmdstat_hset:calls=3,usec=15,usec_per_call=5.00',
        'cmdstat_del:calls=2,usec=8,usec_per_call=4.00',
        'cmdstat_zremrangebyscore:calls=6,usec=30,usec_per_call=5.00',
        'cmdstat_zpopmin:calls=1,usec=4,usec_per_call=4.00',
        'cmdstat_incr:calls=7,usec=14,usec_per_call=2.00',
        'cmdstat_custom_write:calls=2,usec=6,usec_per_call=3.00',
        'cmdstat_info:calls=40,usec=400,usec_per_call=10.00',
        'cmdstat_client|list:calls=20,usec=200,usec_per_call=10.00',
        'cmdstat_ping:calls=3,usec=3,usec_per_call=1.00'
      ].join('\r\n');

      const entries = parseRedisCommandStats({
        cmdstat_get: 'calls=10,usec=50,usec_per_call=5.00,rejected_calls=1,failed_calls=2',
        other: 'ignored'
      });
      expect(entries).toEqual([
        {
          command: 'GET',
          calls: 10,
          usec: 50,
          usecPerCall: 5,
          rejectedCalls: 1,
          failedCalls: 2
        }
      ]);

      expect(parseRedisThroughput([{ value: raw }])).toEqual({
        fetched: 15, // GET (10) + MGET (5)
        inserted: 7, // SET (4) + HSET (3)
        deleted: 9, // DEL (2) + ZREMRANGEBYSCORE (6) + ZPOPMIN (1)
        // INCR only: an unknown command and the panels' own INFO / CLIENT LIST / PING polls count nowhere
        updated: 7
      });
      expect(REDIS_THROUGHPUT_GROUPS.deletedPrefixes).toContain('ZREMRANGEBY');
    });

    it('treats missing or invalid numbers as 0', () => {
      expect(parseRedisThroughput([{ value: 'cmdstat_set:calls=abc,usec=1\r\n' }])).toEqual({
        fetched: 0,
        inserted: 0,
        updated: 0,
        deleted: 0
      });
      expect(parseRedisThroughput([])).toEqual({
        fetched: 0,
        inserted: 0,
        updated: 0,
        deleted: 0
      });
    });
  });

  describe('parseRedisClientList and parseRedisRunningQueries', () => {
    const sample = [
      'id=10 addr=127.0.0.1:50001 name=worker-a db=0 flags=N idle=0 cmd=client|list',
      'id=11 addr=127.0.0.1:50002 name= db=2 flags=b idle=4 cmd=blpop',
      'id=12 addr=127.0.0.1:50003 name=pool-1 db=1 flags=N idle=15 cmd=get'
    ].join('\n');

    it('parses CLIENT LIST lines and splits idle vs non-idle', () => {
      expect(parseRedisClientList(sample)).toHaveLength(3);

      expect(parseRedisRunningQueries([{ value: sample }], false)).toEqual([
        {
          pid: '10',
          database: 'db0',
          application: 'worker-a',
          clientIp: '127.0.0.1:50001',
          query: 'client|list',
          state: 'active',
          durationMs: 0
        },
        {
          pid: '11',
          database: 'db2',
          application: '',
          clientIp: '127.0.0.1:50002',
          query: 'blpop',
          state: 'blocked',
          durationMs: 0
        }
      ]);

      expect(parseRedisRunningQueries([{ value: sample }], true)).toEqual([
        {
          pid: '12',
          database: 'db1',
          application: 'pool-1',
          clientIp: '127.0.0.1:50003',
          query: 'get',
          state: 'idle',
          durationMs: 15000
        }
      ]);
    });
  });

  describe('validateRedisClientId', () => {
    it('accepts decimal integers and rejects anything else', () => {
      expect(validateRedisClientId(42)).toBe('42');
      expect(validateRedisClientId('9007199254740993')).toBe('9007199254740993');
      expect(() => validateRedisClientId('-1')).toThrow(/not a valid Redis client id/);
      expect(() => validateRedisClientId('42; FLUSHALL')).toThrow(/not a valid Redis client id/);
      expect(() => validateRedisClientId('1.5')).toThrow(/not a valid Redis client id/);
      expect(() => validateRedisClientId('')).toThrow(/not a valid Redis client id/);
    });
  });

  describe('parseRedisSlowlog', () => {
    it('parses JSON-encoded slowlog rows, converts usec to ms, and redacts secrets', () => {
      const rows = [
        {
          '#': '1',
          value: JSON.stringify(['101', '1700000000', '2500', ['GET', 'user:1']])
        },
        {
          '#': '2',
          value: JSON.stringify(['102', '1700000001', '500', ['AUTH', 'default', 's3cr3t']])
        },
        {
          '#': '3',
          value: JSON.stringify([
            '103',
            '1700000002',
            '1500',
            ['CONFIG', 'SET', 'requirepass', 'top-secret']
          ])
        },
        {
          '#': '4',
          value: 'not-json'
        }
      ];

      expect(parseRedisSlowlog(rows)).toEqual([
        { query: 'GET user:1', rows: 0, calls: 1, min: 2.5, mean: 2.5, max: 2.5 },
        { query: 'AUTH default [REDACTED]', rows: 0, calls: 1, min: 0.5, mean: 0.5, max: 0.5 },
        {
          query: 'CONFIG SET requirepass [REDACTED]',
          rows: 0,
          calls: 1,
          min: 1.5,
          mean: 1.5,
          max: 1.5
        }
      ]);
    });
  });

  describe('parseRedisLatencyLatest', () => {
    it('parses JSON-encoded latency events and returns empty array when none exist', () => {
      const rows = [
        { '#': '1', value: JSON.stringify(['command', '1700000000', '12', '45']) },
        { '#': '2', value: 'bad-json' }
      ];
      expect(parseRedisLatencyLatest(rows)).toEqual([
        {
          time: new Date(1700000000 * 1000).toISOString(),
          host: 'command',
          message: 'latest 12 ms, max 45 ms'
        }
      ]);
      expect(parseRedisLatencyLatest([])).toEqual([]);
    });
  });

  describe('formatRedisBytesHuman', () => {
    it('formats byte counts in B, KB, MB and GB with one decimal for KB+', () => {
      expect(formatRedisBytesHuman(0)).toBe('0 B');
      expect(formatRedisBytesHuman(-10)).toBe('0 B');
      expect(formatRedisBytesHuman(512)).toBe('512 B');
      expect(formatRedisBytesHuman(1536)).toBe('1.5 KB');
      expect(formatRedisBytesHuman(2 * 1024 * 1024)).toBe('2.0 MB');
      expect(formatRedisBytesHuman(1.25 * 1024 * 1024 * 1024)).toBe('1.3 GB');
    });
  });

  describe('parseRedisMemoryStats', () => {
    it('parses RESP2 flat-pair and RESP3 map replies mapped by mapRedisReply, skipping nested db entries', () => {
      const resp2Reply = [
        'total.allocated',
        '2048',
        'peak.allocated',
        '4096',
        'dataset.bytes',
        '1024',
        'dataset.percentage',
        '50.25',
        'overhead.total',
        '1024',
        'keys.count',
        '12',
        'keys.bytes-per-key',
        '85',
        'fragmentation',
        '1.234',
        'db.0',
        ['overhead.hashtable.main', '512']
      ];
      const resp2Mapped = mapRedisReply(resp2Reply, ['MEMORY', 'STATS'], {
        respVersion: 2,
        sql: 'MEMORY STATS',
        executionTimeMs: 1
      });
      const expected = {
        kind: 'stats',
        items: [
          { label: 'Used', value: '2.0 KB' },
          { label: 'Peak', value: '4.0 KB' },
          { label: 'Dataset', value: '1.0 KB (50.3%)' },
          { label: 'Overhead', value: '1.0 KB' },
          { label: 'Keys', value: '12' },
          { label: 'Bytes per key', value: '85 B' },
          { label: 'Fragmentation', value: '1.23' }
        ]
      };
      expect(parseRedisMemoryStats(resp2Mapped.rows)).toEqual(expected);

      const resp3Reply = new Map<string, unknown>([
        ['peak.allocated', '4096'],
        ['total.allocated', '2048'],
        ['dataset.bytes', '1024'],
        ['dataset.percentage', '50.25'],
        ['overhead.total', '1024'],
        ['keys.count', '12'],
        ['keys.bytes-per-key', '85'],
        ['fragmentation', '1.234'],
        ['db.0', new Map([['overhead.hashtable.main', '512']])]
      ]);
      const resp3Mapped = mapRedisReply(resp3Reply, ['MEMORY', 'STATS'], {
        respVersion: 3,
        sql: 'MEMORY STATS',
        executionTimeMs: 1
      });
      expect(parseRedisMemoryStats(resp3Mapped.rows)).toEqual(expected);
    });

    it('omits missing fields and handles empty rows and dataset without percentage', () => {
      expect(parseRedisMemoryStats([])).toEqual({ kind: 'stats', items: [] });
      expect(
        parseRedisMemoryStats([
          { field: 'dataset.bytes', value: '1024' },
          { field: 'custom.nested', value: '[1,2]' },
          { field: 'custom.obj', value: { a: 1 } }
        ])
      ).toEqual({
        kind: 'stats',
        items: [{ label: 'Dataset', value: '1.0 KB' }]
      });
    });
  });

  describe('parseRedisKeyspace', () => {
    it('parses db lines in ascending numeric order and formats avg_ttl', () => {
      const raw = [
        '# Keyspace',
        'db10:keys=20,expires=5,avg_ttl=1234',
        'db2:keys=100,expires=0,avg_ttl=0',
        'db0:keys=3,expires=1,avg_ttl=500'
      ].join('\r\n');
      expect(parseRedisKeyspace([{ value: raw }])).toEqual({
        kind: 'table',
        columns: ['Database', 'Keys', 'Expires', 'Avg TTL'],
        rows: [
          ['db0', '3', '1', '500 ms'],
          ['db2', '100', '0', '—'],
          ['db10', '20', '5', '1234 ms']
        ],
        emptyMessage: 'No keys'
      });
    });

    it('returns an empty table with No keys when keyspace is empty', () => {
      expect(parseRedisKeyspace([{ value: '# Keyspace\r\n' }])).toEqual({
        kind: 'table',
        columns: ['Database', 'Keys', 'Expires', 'Avg TTL'],
        rows: [],
        emptyMessage: 'No keys'
      });
      expect(parseRedisKeyspace([])).toEqual({
        kind: 'table',
        columns: ['Database', 'Keys', 'Expires', 'Avg TTL'],
        rows: [],
        emptyMessage: 'No keys'
      });
    });
  });

  describe('parseRedisAiRunning and parseRedisAiCommandStats', () => {
    it('returns only non-idle clients with command name only', () => {
      const sample = [
        'id=1 addr=127.0.0.1:5001 name=cli db=0 flags=N idle=0 cmd=get',
        'id=2 addr=127.0.0.1:5002 name=cli db=0 flags=b idle=3 cmd=blpop',
        'id=3 addr=127.0.0.1:5003 name=cli db=0 flags=N idle=10 cmd=set'
      ].join('\n');
      expect(parseRedisAiRunning([{ value: sample }])).toEqual([
        { pid: '1', query: 'get', state: 'active', durationMs: 0 },
        { pid: '2', query: 'blpop', state: 'blocked', durationMs: 0 }
      ]);
    });

    it('returns the top 20 commands sorted by calls with meanMs/maxMs in ms and rows=0', () => {
      const lines = ['# Commandstats'];
      for (let i = 1; i <= 25; i++) {
        lines.push(`cmdstat_cmd${i}:calls=${i},usec=${i * 500},usec_per_call=500.00`);
      }
      const parsed = parseRedisAiCommandStats([{ value: lines.join('\r\n') }]);
      expect(parsed).toHaveLength(20);
      expect(parsed[0]).toEqual({
        query: 'CMD25',
        calls: 25,
        meanMs: 0.5,
        maxMs: 0.5,
        rows: 0
      });
      expect(parsed[19]).toEqual({
        query: 'CMD6',
        calls: 6,
        meanMs: 0.5,
        maxMs: 0.5,
        rows: 0
      });
    });
  });
});
