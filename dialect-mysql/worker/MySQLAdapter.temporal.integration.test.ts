import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mysql from 'mysql2/promise';
import { MySQLAdapter } from './MySQLAdapter';
import { resolveMysqlSessionZone } from './mysqlValues';
import type { ConnectionConfig } from '@shared/types/connection.types';

const MYSQL_TEST = process.env.MYSQL_TEST || process.env.MYSQL_TEST_URL;
const runIntegration = !!MYSQL_TEST;

describe.skipIf(!runIntegration)('MySQLAdapter — date/time delivery integration', () => {
  let adapter: MySQLAdapter;
  let admin: mysql.Connection;
  let config: ConnectionConfig;
  const TABLE = 'darang_temporal_mysql';
  const previousTz = process.env.TZ;

  beforeAll(async () => {
    // A wall clock inside a DST gap in the process zone is where the driver's Date parsing went wrong.
    process.env.TZ = 'America/New_York';
    let url: URL;
    try {
      url = new URL(MYSQL_TEST!);
    } catch {
      url = new URL('mysql://root:123456@127.0.0.1:3306/darang_test');
    }
    const dbName = url.pathname.replace(/^\//, '') || 'darang_test';
    config = {
      id: 'mysql-temporal-test',
      name: 'MySQL Temporal Test',
      dialect: 'mysql',
      host: url.hostname || '127.0.0.1',
      port: Number(url.port) || 3306,
      user: url.username || 'root',
      database: dbName
    };
    const password = decodeURIComponent(url.password || '123456');
    admin = await mysql.createConnection({
      host: config.host,
      port: config.port,
      user: config.user,
      password,
      database: dbName,
      connectTimeout: 5000
    });
    await admin.query(`DROP TABLE IF EXISTS \`${TABLE}\``);
    await admin.query(`
      CREATE TABLE \`${TABLE}\` (
        dt DATETIME(6) PRIMARY KEY,
        ts TIMESTAMP(6) NULL,
        d DATE,
        t TIME,
        label VARCHAR(20)
      )
    `);
    await admin.query('SET time_zone = ?', ['+00:00']);
    await admin.query(
      `INSERT INTO \`${TABLE}\` VALUES ('2026-03-08 02:30:00.123456', '2026-10-17 02:00:00.500000', '2026-03-08', '09:15:30', 'gap')`
    );
    adapter = new MySQLAdapter();
    await adapter.connect(config, password);
  });

  afterAll(async () => {
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
    await admin?.query(`DROP TABLE IF EXISTS \`${TABLE}\``).catch(() => {});
    await admin?.end().catch(() => {});
    await adapter?.disconnect().catch(() => {});
  });

  it('delivers DATETIME, DATE and TIME as the exact server text', async () => {
    const res = await adapter.query(`SELECT dt, d, t FROM \`${TABLE}\``);
    expect(res.rows[0].dt).toBe('2026-03-08 02:30:00.123456');
    expect(res.rows[0].d).toBe('2026-03-08');
    expect(res.rows[0].t).toBe('09:15:30');
  });

  it('marks the columns and reports the session zone for TIMESTAMP only', async () => {
    const res = await adapter.query(`SELECT dt, ts, d, t, label FROM \`${TABLE}\``);
    expect(res.fields.map(f => f.temporal)).toEqual([
      'wallclock',
      'instant',
      'date',
      'time',
      undefined
    ]);
    // A new session starts from the global setting; the admin connection's own SET does not apply.
    const [rows] = await admin.query('SELECT @@global.time_zone AS tz, @@system_time_zone AS sys');
    const row = (rows as Array<{ tz: string; sys: string }>)[0];
    expect(res.fields[1].sessionZone).toBe(resolveMysqlSessionZone(row.tz, row.sys));
    expect(res.fields[0].sessionZone).toBeUndefined();
  });

  it('follows a SET time_zone made by the user inside a transaction', async () => {
    await adapter.beginTransaction();
    try {
      await adapter.query(`SET time_zone = '+09:00'`);
      const res = await adapter.query(`SELECT ts FROM \`${TABLE}\``);
      expect(res.fields[0].sessionZone).toBe('+09:00');
      // 02:00:00 UTC is 11:00:00 at +09:00
      expect(res.rows[0].ts).toBe('2026-10-17 11:00:00.500000');
    } finally {
      await adapter.rollback();
    }
  });

  it('updates and deletes a row addressed by its DATETIME text', async () => {
    const upd = await adapter.updateRow(
      config.database!,
      TABLE,
      { dt: '2026-03-08 02:30:00.123456' },
      { label: 'edited' }
    );
    expect(upd.affectedRows).toBe(1);
    const del = await adapter.deleteRow(config.database!, TABLE, {
      dt: '2026-03-08 02:30:00.123456'
    });
    expect(del.affectedRows).toBe(1);
  });
});
