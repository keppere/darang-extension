import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from 'pg';
import { PostgreSQLAdapter } from './PostgreSQLAdapter';
import type { ConnectionConfig } from '@shared/types/connection.types';

const PG_TEST_URL =
  process.env.PG_TEST_URL || 'postgresql://postgres:123456@127.0.0.1:5432/darang_test';

interface PgTestConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

const defaultTestConfig: PgTestConfig = {
  host: '127.0.0.1',
  port: 5432,
  user: 'postgres',
  password: '123456',
  database: 'darang_test'
};

function parsePgUrl(rawUrl: string): PgTestConfig {
  try {
    const url = new URL(rawUrl);
    return {
      host: url.hostname || '127.0.0.1',
      port: Number(url.port) || 5432,
      user: url.username || 'postgres',
      password: decodeURIComponent(url.password) || '123456',
      database: url.pathname.substring(1) || 'darang_test'
    };
  } catch {
    const match = rawUrl.match(/postgres(?:ql)?:\/\/([^:]+):([^@]+)@([^:]+):(\d+)\/(.+)/);
    if (match) {
      return {
        user: match[1],
        password: match[2],
        host: match[3],
        port: Number(match[4]),
        database: match[5]
      };
    }
    return defaultTestConfig;
  }
}

const parsedConfig: PgTestConfig = parsePgUrl(PG_TEST_URL);

async function verifyServerAndDb(): Promise<boolean> {
  let client: Client | null = null;
  try {
    client = new Client({
      host: parsedConfig.host,
      port: parsedConfig.port,
      user: parsedConfig.user,
      password: parsedConfig.password,
      database: 'postgres',
      connectionTimeoutMillis: 2000
    });
    await client.connect();

    const res = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [
      parsedConfig.database
    ]);
    if (res.rows.length === 0) {
      await client.query(`CREATE DATABASE "${parsedConfig.database.replace(/"/g, '""')}"`);
    }

    await client.end();
    return true;
  } catch {
    if (client) {
      try {
        await client.end();
      } catch {
        // ignore: closing a probe connection that may already be dead
      }
    }
    return false;
  }
}

const isDbReachable = await verifyServerAndDb();

describe.runIf(isDbReachable)('PostgreSQLAdapter cancel and maxRows integration', () => {
  let adapter: PostgreSQLAdapter;
  const testConfig: ConnectionConfig = {
    id: 'test-pg-cancel',
    name: 'Test Postgres Cancel',
    dialect: 'postgresql',
    host: parsedConfig.host,
    port: parsedConfig.port,
    user: parsedConfig.user,
    password: parsedConfig.password,
    database: parsedConfig.database
  };

  beforeAll(async () => {
    adapter = new PostgreSQLAdapter();
    await adapter.connect(testConfig, parsedConfig.password);
  });

  afterAll(async () => {
    if (adapter) {
      await adapter.disconnect();
    }
  });

  it('cancels pg_sleep(30) with ECANCEL within a few seconds while sibling pg_sleep(1) completes normally', async () => {
    let slowError: unknown = null;
    const slowQuery = adapter
      .query('SELECT pg_sleep(30)', [], undefined, undefined, undefined, undefined, undefined, {
        queryId: 'sleep-30'
      })
      .catch(err => {
        slowError = err;
      });

    const quickQuery = adapter.query(
      'SELECT pg_sleep(1)',
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { queryId: 'sleep-1' }
    );

    // Give both queries time to check out a client and begin executing
    await new Promise(resolve => setTimeout(resolve, 300));

    expect(adapter.activeQueries.has('sleep-30')).toBe(true);
    expect(adapter.activeQueries.has('sleep-1')).toBe(true);

    const cancelled = await adapter.cancelQuery('sleep-30');
    expect(cancelled).toBe(true);

    // Wait for the slow query to reject
    await slowQuery;
    expect(slowError).toMatchObject({ code: 'ECANCEL' });

    // Assert the quick query completed normally without interference
    const quickRes = await quickQuery;
    expect(quickRes).toBeDefined();

    expect(adapter.activeQueries.has('sleep-30')).toBe(false);
    expect(adapter.activeQueries.has('sleep-1')).toBe(false);
  });

  it('generate_series(1, 100000) with maxRows: 100 returns 100 rows with truncated: true', async () => {
    const res = await adapter.query(
      'SELECT generate_series(1, 100000) AS n',
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { maxRows: 100 }
    );

    expect(res.rows).toHaveLength(100);
    expect(res.rowCount).toBe(100);
    expect(res.truncated).toBe(true);
  });

  it('generate_series(1, 100) with maxRows: 100 is not truncated', async () => {
    const res = await adapter.query(
      'SELECT generate_series(1, 100) AS n',
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { maxRows: 100 }
    );

    expect(res.rows).toHaveLength(100);
    expect(res.rowCount).toBe(100);
    expect(res.truncated).toBeUndefined();
  });

  it('cancelQuery resolves false for unknown or already completed queries', async () => {
    const resUnknown = await adapter.cancelQuery('nonexistent-query-id');
    expect(resUnknown).toBe(false);

    await adapter.query('SELECT 1', [], undefined, undefined, undefined, undefined, undefined, {
      queryId: 'quick-finished'
    });

    const resFinished = await adapter.cancelQuery('quick-finished');
    expect(resFinished).toBe(false);
  });
});
