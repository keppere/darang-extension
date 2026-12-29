import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mysql from 'mysql2/promise';
import { MySQLAdapter } from './MySQLAdapter';
import type { ConnectionConfig } from '@shared/types/connection.types';

// ── Database connection configuration ─────────────────────────────────────────
const MYSQL_TEST_URL =
  process.env.MYSQL_TEST_URL || 'mysql://root:123456@127.0.0.1:3306/darang_test';

interface MysqlTestConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

let urlConfig: MysqlTestConfig | null = null;
try {
  const url = new URL(MYSQL_TEST_URL);
  urlConfig = {
    host: url.hostname,
    port: Number(url.port) || 3306,
    user: url.username,
    password: decodeURIComponent(url.password),
    database: url.pathname.substring(1)
  };
} catch {
  const match = MYSQL_TEST_URL.match(/mysql:\/\/([^:]+):([^@]+)@([^:]+):(\d+)\/(.+)/);
  if (match) {
    urlConfig = {
      user: match[1],
      password: match[2],
      host: match[3],
      port: Number(match[4]),
      database: match[5]
    };
  }
}

const parsedConfig: MysqlTestConfig = urlConfig ?? {
  host: '127.0.0.1',
  port: 3306,
  user: 'root',
  password: '123456',
  database: 'darang_test'
};

// ── Helper to verify server connection and create DB if missing ────────────────
async function verifyServerAndDb(): Promise<boolean> {
  let tempConn: mysql.Connection | null = null;
  try {
    tempConn = await mysql.createConnection({
      host: parsedConfig.host,
      port: parsedConfig.port,
      user: parsedConfig.user,
      password: parsedConfig.password,
      connectTimeout: 2000
    });

    await tempConn.query(`CREATE DATABASE IF NOT EXISTS \`${parsedConfig.database}\``);
    await tempConn.end();
    return true;
  } catch (err) {
    if (tempConn) {
      try {
        await tempConn.end();
      } catch {
        // ignore: closing a probe connection that may already be dead
      }
    }
    console.warn(
      '[MySQL Cancel Test] Local MySQL server not reachable. Skipping integration tests.',
      err
    );
    return false;
  }
}

const isDbReachable = await verifyServerAndDb();

describe.runIf(isDbReachable)('MySQL Adapter Cancel & MaxRows Integration Tests', () => {
  let adapter: MySQLAdapter;
  const connectionConfig: ConnectionConfig = {
    id: 'test-mysql-cancel',
    name: 'Test MySQL Cancel Connection',
    dialect: 'mysql',
    host: parsedConfig.host,
    port: parsedConfig.port,
    user: parsedConfig.user,
    password: parsedConfig.password,
    database: parsedConfig.database
  };

  beforeAll(async () => {
    adapter = new MySQLAdapter();
    await adapter.connect(connectionConfig, parsedConfig.password);
  });

  afterAll(async () => {
    await adapter.disconnect();
  });

  it('cancels SELECT SLEEP(30) by queryId while SELECT 1 continues and finishes', async () => {
    const sleepQueryId = 'q-live-sleep-30';
    const sleepPromise = adapter.query(
      'SELECT SLEEP(30) AS slept',
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { queryId: sleepQueryId }
    );
    // Listened to from the start: it rejects while the test still waits for `cancelQuery`.
    const rejection = expect(sleepPromise).rejects.toMatchObject({ code: 'ECANCEL' });

    // Give the query a moment to start on the server and register its threadId
    await new Promise(resolve => setTimeout(resolve, 300));

    // Ensure the query is tracked
    expect(adapter.activeQueries.has(sleepQueryId)).toBe(true);

    // Concurrently run a SELECT 1 query
    const fastPromise = adapter.query<{ num: number }>('SELECT 1 AS num');

    // Cancel the sleep query
    const cancelled = await adapter.cancelQuery(sleepQueryId);
    expect(cancelled).toBe(true);

    // The cancelled query must reject with ECANCEL
    await rejection;

    // The sibling query must succeed unaffected
    const fastResult = await fastPromise;
    expect(Number(fastResult.rows[0].num)).toBe(1);

    // The sleep query ID record must be deleted on completion/cancellation
    expect(adapter.activeQueries.has(sleepQueryId)).toBe(false);
  });

  it('delivers at most 100 rows with maxRows: 100 on a 100k-row result and sets truncated: true', async () => {
    const sql100k = `
      SELECT a.n + b.n*10 + c.n*100 + d.n*1000 + e.n*10000 AS num
      FROM (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) a
      CROSS JOIN (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) b
      CROSS JOIN (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) c
      CROSS JOIN (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) d
      CROSS JOIN (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) e
    `;

    // 1. Without onRowBatch
    const resultBuffered = await adapter.query(
      sql100k,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { maxRows: 100 }
    );
    expect(resultBuffered.rows.length).toBe(100);
    expect(resultBuffered.rowCount).toBe(100);
    expect(resultBuffered.truncated).toBe(true);

    // 2. With onRowBatch
    const batches: Record<string, unknown>[] = [];
    const resultStreamed = await adapter.query(
      sql100k,
      [],
      undefined,
      batch => batches.push(...batch),
      undefined,
      undefined,
      undefined,
      { maxRows: 100 }
    );
    expect(batches.length).toBe(100);
    expect(resultStreamed.rowCount).toBe(100);
    expect(resultStreamed.truncated).toBe(true);

    // 3. Pool remains healthy and functional for subsequent queries
    const healthyCheck = await adapter.query<{ ok: number }>('SELECT 1 AS ok');
    expect(Number(healthyCheck.rows[0].ok)).toBe(1);
  });

  it('does not truncate an exact-fit result (100 rows with maxRows: 100)', async () => {
    const sql100 = `
      SELECT a.n + b.n*10 AS num
      FROM (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) a
      CROSS JOIN (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) b
    `;

    const res = await adapter.query(
      sql100,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { maxRows: 100 }
    );
    expect(res.rows.length).toBe(100);
    expect(res.rowCount).toBe(100);
    expect(res.truncated).toBeUndefined();
  });
});
