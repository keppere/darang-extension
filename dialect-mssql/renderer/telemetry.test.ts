import { describe, it, expect } from 'vitest';
import { MssqlProvider } from './telemetry';

describe('MssqlProvider', () => {
  const provider = new MssqlProvider();

  describe('connection stats', () => {
    it('sums connected/active from sys.dm_exec_sessions', () => {
      expect(provider.getConnectionStatsQuery()).toContain('sys.dm_exec_sessions');
      expect(provider.parseConnectionStats([{ connected: 12, active: 3 }])).toEqual({
        connected: 12,
        active: 3
      });
    });

    it('defaults to zero on an empty result', () => {
      expect(provider.parseConnectionStats([])).toEqual({ connected: 0, active: 0 });
    });
  });

  describe('index read ratio', () => {
    it('queries the buffer cache hit ratio counters', () => {
      const sql = provider.getIndexReadRatioQuery();
      expect(sql).toContain('sys.dm_os_performance_counters');
      expect(sql).toContain('Buffer cache hit ratio');
    });

    it('divides ratio by base as a percentage', () => {
      expect(provider.parseIndexReadRatio([{ ratio: 950, base: 1000 }])).toBe(95);
    });

    it('falls back to 100 when base is zero or missing', () => {
      expect(provider.parseIndexReadRatio([{ ratio: 0, base: 0 }])).toBe(100);
      expect(provider.parseIndexReadRatio([])).toBe(100);
    });
  });

  describe('throughput', () => {
    it('queries sys.dm_db_index_operational_stats', () => {
      expect(provider.getThroughputQuery('mydb')).toContain('sys.dm_db_index_operational_stats');
    });

    it('parses fetched/inserted/updated/deleted', () => {
      expect(
        provider.parseThroughput([{ fetched: 10, inserted: 2, updated: 3, deleted: 1 }])
      ).toEqual({ fetched: 10, inserted: 2, updated: 3, deleted: 1 });
    });
  });

  describe('running queries', () => {
    it('joins sessions, requests and connections, surfacing the blocking session', () => {
      const sql = provider.getRunningQueriesQuery();
      expect(sql).toContain('sys.dm_exec_sessions');
      expect(sql).toContain('sys.dm_exec_requests');
      expect(sql).toContain('blocking_session_id');
    });

    it('surfaces a real blocking session id as blockedBy', () => {
      const rows = [
        {
          session_id: 55,
          database_name: 'db',
          application: 'app',
          client_ip: '10.0.0.1',
          query: 'SELECT 1',
          state: 'running',
          duration_ms: 120,
          blocking_session_id: 61
        }
      ];
      expect(provider.parseRunningQueries(rows, false)).toEqual([
        {
          pid: 55,
          database: 'db',
          application: 'app',
          clientIp: '10.0.0.1',
          query: 'SELECT 1',
          state: 'running',
          durationMs: 120,
          blockedBy: 61
        }
      ]);
    });

    it('surfaces blocking_session_id = 0 as undefined (not blocked)', () => {
      const rows = [
        {
          session_id: 55,
          database_name: 'db',
          application: 'app',
          client_ip: '10.0.0.1',
          query: 'SELECT 1',
          state: 'running',
          duration_ms: 120,
          blocking_session_id: 0
        }
      ];
      expect(provider.parseRunningQueries(rows, false)[0].blockedBy).toBeUndefined();
    });

    it('filters to sleeping sessions when onlyIdle is true, and away from them otherwise', () => {
      const rows = [
        { session_id: 1, state: 'running', duration_ms: 1, blocking_session_id: 0 },
        { session_id: 2, state: 'sleeping', duration_ms: 1, blocking_session_id: 0 }
      ];
      expect(provider.parseRunningQueries(rows, true).map(r => r.pid)).toEqual([2]);
      expect(provider.parseRunningQueries(rows, false).map(r => r.pid)).toEqual([1]);
    });
  });

  describe('terminate', () => {
    it('accepts a real integer session id', () => {
      expect(provider.getTerminateQuery(42)).toBe('KILL 42;');
      expect(provider.getTerminateQuery('42')).toBe('KILL 42;');
    });

    it('rejects a non-integer / injection attempt', () => {
      expect(() => provider.getTerminateQuery('42; DROP TABLE users;--')).toThrow();
      expect(() => provider.getTerminateQuery('abc')).toThrow();
      expect(() => provider.getTerminateQuery(1.5)).toThrow();
      expect(() => provider.getTerminateQuery(0)).toThrow();
      expect(() => provider.getTerminateQuery(-1)).toThrow();
    });
  });

  describe('query stats', () => {
    it('reads the plan cache and adds Query Store texts the cache lacks, rather than choosing one', () => {
      const sql = provider.getQueryStatsQuery();
      expect(sql).toContain('sys.dm_exec_query_stats');
      expect(sql).toContain('sys.query_store_runtime_stats');
      // Query Store being "on" (SQL Server 2022 default) must not hide statements it did not capture.
      expect(sql).not.toContain('database_query_store_options');
      expect(sql).toContain('WHERE query NOT IN (SELECT query FROM cache WHERE query IS NOT NULL)');
    });

    it('parses rows/calls/min/mean/max', () => {
      expect(
        provider.parseQueryStats([
          { query: 'SELECT 1', rows: 5, calls: 2, min: 0.1, mean: 0.2, max: 0.3 }
        ])
      ).toEqual([{ query: 'SELECT 1', rows: 5, calls: 2, min: 0.1, mean: 0.2, max: 0.3 }]);
    });
  });

  describe('reset query stats', () => {
    it('is not offered', () => {
      expect(() => provider.getResetQueryStatsQuery()).toThrow(/FREEPROCCACHE/);
    });
  });

  describe('logs', () => {
    it('branches on EngineEdition and falls back off xp_readerrorlog', () => {
      const sql = provider.getLogsQuery();
      expect(sql).toContain("SERVERPROPERTY('EngineEdition')");
      expect(sql).toContain('xp_readerrorlog');
    });

    it('leaves out what a log row does not say', () => {
      expect(provider.parseLogs([{ Text: 'x' }])).toEqual([{ time: '', host: '', message: 'x' }]);
    });

    it('parses LogDate/ProcessInfo/Text into time/host/message', () => {
      const parsed = provider.parseLogs([
        { LogDate: '2026-01-01T00:00:00.000Z', ProcessInfo: 'spid51', Text: 'Server started.' }
      ]);
      expect(parsed).toEqual([
        {
          time: new Date('2026-01-01T00:00:00.000Z').toLocaleString(),
          host: 'spid51',
          message: 'Server started.'
        }
      ]);
    });
  });
});
