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
});
