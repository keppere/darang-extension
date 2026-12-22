import { describe, expect, it } from 'vitest';
import { RedisTelemetryProvider } from './telemetry';

describe('RedisTelemetryProvider', () => {
  const provider = new RedisTelemetryProvider();

  it('advertises Redis server telemetry, query stats and logs without SQL-only panels', () => {
    expect(provider.supportsTelemetry).toBe(true);
    expect(provider.supportsQueryStats).toBe(true);
    expect(provider.supportsLogs).toBe(true);
    expect(provider.showsBlockedBy).toBe(false);
    expect(provider.statsRemedy).toBeNull();
    expect(provider.logsRemedy).toBeNull();
    expect(provider.logsPreflight).toBeNull();
    expect(provider.hasTopQueriesPanel).toBe(false);
  });

  it('configures AI context queries using CLIENT LIST and INFO commandstats (never SLOWLOG)', () => {
    expect(provider.aiContextQueries?.runningQueries).toBe('CLIENT LIST');
    expect(provider.aiContextQueries?.queryStats).toBe('INFO commandstats');
    expect(provider.aiContextQueries?.runningDurationToMs).toBe(1000);
    expect(provider.aiContextQueries?.parseRunning).toBeDefined();
    expect(provider.aiContextQueries?.parseStats).toBeDefined();

    expect(
      provider.aiContextQueries?.parseRunning?.([
        {
          value:
            'id=1 addr=127.0.0.1:1 db=0 flags=N idle=0 cmd=get\nid=2 addr=127.0.0.1:2 db=0 flags=N idle=5 cmd=ping\n'
        }
      ])
    ).toEqual([{ pid: '1', query: 'get', state: 'active', durationMs: 0 }]);

    expect(
      provider.aiContextQueries?.parseStats?.([
        { value: 'cmdstat_get:calls=10,usec=2000,usec_per_call=200.00\r\n' }
      ])
    ).toEqual([{ query: 'GET', calls: 10, meanMs: 0.2, maxMs: 0.2, rows: 0 }]);
  });

  it('provides Redis Insights labels and Memory + Keyspace cards', () => {
    expect(provider.insightsLabels).toEqual({
      connectionsTitle: 'Clients',
      connected: 'Connected clients',
      active: 'Blocked clients',
      readRatioTitle: 'Keyspace hit ratio',
      readRatio: 'Lookups that hit a key',
      throughputTitle: 'Commands',
      fetch: 'Reads',
      insert: 'Inserts',
      update: 'Updates',
      delete: 'Deletes'
    });
    expect(provider.insightsCards?.map(c => [c.id, c.title, c.query])).toEqual([
      ['memory', 'Memory', 'MEMORY STATS'],
      ['keyspace', 'Keyspace', 'INFO keyspace']
    ]);
    expect(
      provider.insightsCards?.[0].parse([
        { field: 'total.allocated', value: '2048' },
        { field: 'db.0', value: '{"overhead":1}' }
      ])
    ).toEqual({
      kind: 'stats',
      items: [{ label: 'Used', value: '2.0 KB' }]
    });
    expect(provider.insightsCards?.[1].parse([{ value: '# Keyspace\r\n' }])).toEqual({
      kind: 'table',
      columns: ['Database', 'Keys', 'Expires', 'Avg TTL'],
      rows: [],
      emptyMessage: 'No keys'
    });
  });

  it('returns the expected Redis commands for each panel', () => {
    expect(provider.getConnectionStatsQuery()).toBe('INFO clients');
    expect(provider.getIndexReadRatioQuery()).toBe('INFO stats');
    expect(provider.getThroughputQuery('db0')).toBe('INFO commandstats');
    expect(provider.getRunningQueriesQuery()).toBe('CLIENT LIST');
    expect(provider.getTerminateQuery(42)).toBe('CLIENT KILL ID 42');
    expect(provider.getQueryStatsQuery()).toBe('SLOWLOG GET 128');
    expect(provider.getResetQueryStatsQuery()).toBe('SLOWLOG RESET');
    expect(provider.getLogsQuery()).toBe('LATENCY LATEST');
  });

  it('rejects non-decimal client ids in getTerminateQuery', () => {
    expect(() => provider.getTerminateQuery('42; FLUSHALL')).toThrow(/not a valid Redis client id/);
    expect(() => provider.getTerminateQuery(-5)).toThrow(/not a valid Redis client id/);
  });

  it('delegates parsing to the pure shared parsers', () => {
    expect(
      provider.parseConnectionStats([
        { value: '# Clients\r\nconnected_clients:5\r\nblocked_clients:1\r\n' }
      ])
    ).toEqual({ connected: 5, active: 1 });

    expect(
      provider.parseIndexReadRatio([
        { value: '# Stats\r\nkeyspace_hits:80\r\nkeyspace_misses:20\r\n' }
      ])
    ).toBe(80);

    expect(
      provider.parseThroughput([
        {
          value:
            'cmdstat_get:calls=3,usec=9\r\ncmdstat_set:calls=2,usec=6\r\ncmdstat_del:calls=1,usec=2\r\ncmdstat_incr:calls=4,usec=8\r\n'
        }
      ])
    ).toEqual({ fetched: 3, inserted: 2, deleted: 1, updated: 4 });

    expect(
      provider.parseRunningQueries(
        [{ value: 'id=9 addr=127.0.0.1:1234 name=cli db=0 flags=N idle=0 cmd=info\n' }],
        false
      )
    ).toEqual([
      {
        pid: '9',
        database: 'db0',
        application: 'cli',
        clientIp: '127.0.0.1:1234',
        query: 'info',
        state: 'active',
        durationMs: 0
      }
    ]);

    expect(
      provider.parseQueryStats([
        {
          '#': '1',
          value: JSON.stringify(['1', '1700000000', '3000', ['AUTH', 'secret-pass']])
        }
      ])
    ).toEqual([{ query: 'AUTH [REDACTED]', rows: 0, calls: 1, min: 3, mean: 3, max: 3 }]);

    expect(
      provider.parseLogs([{ '#': '1', value: JSON.stringify(['command', '1700000000', '5', '9']) }])
    ).toEqual([
      {
        time: new Date(1700000000 * 1000).toISOString(),
        host: 'command',
        message: 'latest 5 ms, max 9 ms'
      }
    ]);
  });
});
