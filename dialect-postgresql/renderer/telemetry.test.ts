import { describe, expect, it } from 'vitest';
import { PostgreSQLProvider } from './telemetry';

describe('PostgreSQLProvider', () => {
  const provider = new PostgreSQLProvider();

  // pg_stat_activity also lists the server's own processes (checkpointer, walwriter, io workers…).
  it.each([
    ['connection counts', provider.getConnectionStatsQuery()],
    ['running queries', provider.getRunningQueriesQuery()],
    ['what the assistant reads', provider.aiContextQueries.runningQueries]
  ])('asks for client sessions only: %s', (_what, sql) => {
    expect(sql).toMatch(/FROM pg_stat_activity\s+WHERE backend_type = 'client backend'/);
  });

  it('counts the rows read from user tables only, not the catalog reads of its own panels', () => {
    const sql = provider.getThroughputQuery('app');
    expect(sql).toMatch(
      /FROM pg_stat_user_tables\)[\s\S]+FROM pg_stat_user_indexes\)\)::bigint as fetched/
    );
    expect(sql).not.toMatch(/tup_returned/);
  });

  it('lists the statements of client sessions with their real client', () => {
    const sql = provider.getLogsQuery();
    expect(sql).toMatch(/FROM pg_stat_activity\s+WHERE backend_type = 'client backend'/);
    expect(sql).toContain('client_addr');
    expect(sql).not.toContain('postgres.service');
  });

  it('leaves out what a log row does not say', () => {
    expect(provider.parseLogs([{ message: 'SELECT 1' }])).toEqual([
      { time: '', host: '', message: 'SELECT 1' }
    ]);
  });
});
