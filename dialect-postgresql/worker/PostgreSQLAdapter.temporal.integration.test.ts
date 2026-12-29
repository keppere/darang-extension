import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from 'pg';
import { PostgreSQLAdapter } from './PostgreSQLAdapter';
import type { ConnectionConfig } from '@shared/types/connection.types';

const PG_TEST_URL =
  process.env.PG_TEST_URL || process.env.POSTGRES_TEST_URL || process.env.POSTGRES_TEST;
const runIntegration = !!PG_TEST_URL;

describe.skipIf(!runIntegration)('PostgreSQLAdapter — date/time delivery integration', () => {
  let adapter: PostgreSQLAdapter;
  let admin: Client;
  let config: ConnectionConfig;
  const TABLE = 'darang_temporal_pg';
  const previousTz = process.env.TZ;

  beforeAll(async () => {
    // The process zone is where a driver-parsed wall clock goes wrong: 02:30 on 2026-03-08 does not
    // exist in New York.
    process.env.TZ = 'America/New_York';
    let url: URL;
    try {
      url = new URL(PG_TEST_URL!);
    } catch {
      url = new URL('postgresql://postgres:123456@127.0.0.1:5432/darang_test');
    }
    config = {
      id: 'pg-temporal-test',
      name: 'PostgreSQL Temporal Test',
      dialect: 'postgresql',
      host: url.hostname || '127.0.0.1',
      port: Number(url.port) || 5432,
      user: url.username || 'postgres',
      database: url.pathname.replace(/^\//, '') || 'darang_test'
    };
    const password = decodeURIComponent(url.password || '123456');
    admin = new Client({
      host: config.host,
      port: config.port,
      user: config.user,
      password,
      database: config.database
    });
    await admin.connect();
    await admin.query(`DROP TABLE IF EXISTS "${TABLE}"`);
    await admin.query(`
      CREATE TABLE "${TABLE}" (
        ts timestamp(6) PRIMARY KEY,
        tstz timestamptz(6),
        d date,
        t time,
        label text
      )
    `);
    await admin.query(
      `INSERT INTO "${TABLE}" VALUES ('2026-03-08 02:30:00.123456', '2026-10-17 09:00:00.5+07', '2026-03-08', '09:15:30', 'gap')`
    );
    adapter = new PostgreSQLAdapter();
    await adapter.connect(config, password);
  });

  afterAll(async () => {
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
    await admin?.query(`DROP TABLE IF EXISTS "${TABLE}"`).catch(() => {});
    await admin?.end().catch(() => {});
    await adapter?.disconnect().catch(() => {});
  });

  it('delivers timestamp and date as exact text, even for a wall clock inside a DST gap', async () => {
    const res = await adapter.query(`SELECT ts, d, t FROM "${TABLE}"`);
    expect(res.rows[0].ts).toBe('2026-03-08 02:30:00.123456');
    expect(res.rows[0].d).toBe('2026-03-08');
    expect(res.rows[0].t).toBe('09:15:30');
  });

  it('delivers timestamptz with its offset and every digit', async () => {
    const res = await adapter.query(
      `SELECT tstz, timestamptz '2025-03-15 14:25:36.123456+00' AS micros FROM "${TABLE}"`
    );
    const [{ tstz, micros }] = res.rows as Array<Record<string, string>>;
    expect(new Date(tstz).toISOString()).toBe('2026-10-17T02:00:00.500Z');
    expect(micros).toMatch(/36\.123456[+-]\d\d/);
  });

  it('delivers interval and interval[] as the server text, never a PostgresInterval object', async () => {
    const res = await adapter.query(
      `SELECT '1 year 2 mons 3 days 04:05:06'::interval AS iv, ARRAY['1 day'::interval, '02:00:00'::interval] AS ivs, NULL::interval AS nul`
    );
    expect(res.rows[0].iv).toBe('1 year 2 mons 3 days 04:05:06');
    expect(res.rows[0].ivs).toEqual(['1 day', '02:00:00']);
    expect(res.rows[0].nul).toBeNull();
  });

  it('marks the columns', async () => {
    const res = await adapter.query(`SELECT ts, tstz, d, t, label FROM "${TABLE}"`);
    expect(res.fields.map(f => f.temporal)).toEqual([
      'wallclock',
      'instant',
      'date',
      'time',
      undefined
    ]);
  });

  it('leaves pool reads (catalog, explorer) on the driver defaults', async () => {
    const pool = adapter.getPoolForDatabase(config.database);
    const res = await pool.query<{ ts: Date; d: Date }>(
      `SELECT '2026-03-08 02:30:00'::timestamp AS ts, '2026-03-08'::date AS d`
    );
    expect(res.rows[0].ts).toBeInstanceOf(Date);
    expect(res.rows[0].d).toBeInstanceOf(Date);
  });

  it('updates and deletes a row addressed by its timestamp text', async () => {
    const upd = await adapter.updateRow(
      config.database!,
      TABLE,
      { ts: '2026-03-08 02:30:00.123456' },
      { label: 'edited' }
    );
    expect(upd.affectedRows).toBe(1);
    const check = await adapter.query(`SELECT label FROM "${TABLE}"`);
    expect(check.rows[0].label).toBe('edited');
    const del = await adapter.deleteRow(config.database!, TABLE, {
      ts: '2026-03-08 02:30:00.123456'
    });
    expect(del.affectedRows).toBe(1);
  });
});
