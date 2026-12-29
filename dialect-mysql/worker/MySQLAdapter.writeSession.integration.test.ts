import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mysql from 'mysql2/promise';
import { MySQLAdapter } from './MySQLAdapter';
import type { ConnectionConfig } from '@shared/types/connection.types';

const MYSQL_TEST = process.env.MYSQL_TEST || process.env.MYSQL_TEST_URL;

describe.skipIf(!MYSQL_TEST)('MySQLAdapter write sessions', () => {
  const DB = 'darang_e2e_write_session';
  let admin: mysql.Connection;
  let adapter: MySQLAdapter;

  beforeAll(async () => {
    const url = new URL(MYSQL_TEST!);
    const config = {
      id: 'ws',
      name: 'ws',
      dialect: 'mysql',
      host: url.hostname,
      port: Number(url.port) || 3306,
      user: url.username || 'root'
    } as ConnectionConfig;
    const password = decodeURIComponent(url.password);
    admin = await mysql.createConnection({
      host: config.host,
      port: config.port,
      user: config.user,
      password
    });
    await admin.query(`DROP DATABASE IF EXISTS \`${DB}\``);
    await admin.query(`CREATE DATABASE \`${DB}\``);
    await admin.query(
      `CREATE TABLE \`${DB}\`.t (id INT PRIMARY KEY, parent INT, FOREIGN KEY (parent) REFERENCES \`${DB}\`.t (id))`
    );
    adapter = new MySQLAdapter();
    await adapter.connect(config, password);
  });

  afterAll(async () => {
    await adapter?.disconnect().catch(() => {});
    await admin?.query(`DROP DATABASE IF EXISTS \`${DB}\``).catch(() => {});
    await admin?.end().catch(() => {});
  });

  it('applies the session variables it was given, and nothing else', async () => {
    const { sessionId } = await adapter.beginWriteSession(DB, {
      sqlMode: 'NO_AUTO_VALUE_ON_ZERO',
      timeZone: '+00:00',
      foreignKeyChecks: false,
      uniqueChecks: true
    });
    const r = await adapter.queryWriteSession(
      sessionId,
      'SELECT @@sql_mode AS m, @@session.time_zone AS z, @@foreign_key_checks AS fk, DATABASE() AS db'
    );
    expect(r.rows[0]).toMatchObject({ m: 'NO_AUTO_VALUE_ON_ZERO', z: '+00:00', db: DB });
    expect(Number(r.rows[0].fk)).toBe(0);
    await adapter.endWriteSession(sessionId);
  });

  it('keeps its transaction away from every other query on the adapter', async () => {
    const { sessionId } = await adapter.beginWriteSession(DB, { foreignKeyChecks: false });
    await adapter.queryWriteSession(sessionId, 'START TRANSACTION');
    await adapter.queryWriteSession(sessionId, 'INSERT INTO t VALUES (1, 99)'); // would break the foreign key if checks were on
    // A query on the adapter itself does not see the uncommitted row and is not inside the transaction.
    const outside = await adapter.query(`SELECT COUNT(*) AS c FROM \`${DB}\`.t`);
    expect(Number(outside.rows[0].c)).toBe(0);
    await adapter.queryWriteSession(sessionId, 'COMMIT');
    const after = await adapter.query(`SELECT COUNT(*) AS c FROM \`${DB}\`.t`);
    expect(Number(after.rows[0].c)).toBe(1);
    await adapter.endWriteSession(sessionId);
  });

  it('rolls back what was left open when the session ends', async () => {
    const { sessionId } = await adapter.beginWriteSession(DB, { foreignKeyChecks: false });
    await adapter.queryWriteSession(sessionId, 'START TRANSACTION');
    await adapter.queryWriteSession(sessionId, 'INSERT INTO t VALUES (2, NULL)');
    await adapter.endWriteSession(sessionId);
    const r = await adapter.query(`SELECT COUNT(*) AS c FROM \`${DB}\`.t WHERE id = 2`);
    expect(Number(r.rows[0].c)).toBe(0);
  });

  it('refuses an unknown or ended session', async () => {
    await expect(adapter.queryWriteSession('nope', 'SELECT 1')).rejects.toThrow(
      /not found or has expired/
    );
    const { sessionId } = await adapter.beginWriteSession(DB);
    await adapter.endWriteSession(sessionId);
    await adapter.endWriteSession(sessionId); // ending twice is harmless
    await expect(adapter.queryWriteSession(sessionId, 'SELECT 1')).rejects.toThrow();
  });

  it('runs SQL as given: a line that looks like a CLI command is not rewritten', async () => {
    const { sessionId } = await adapter.beginWriteSession(DB);
    const r = await adapter.queryWriteSession(sessionId, "SELECT 'a' AS x\n-- source\n");
    expect(r.rows[0].x).toBe('a');
    await adapter.endWriteSession(sessionId);
  });

  it('leaves its settings on no connection that serves the user', async () => {
    const settings =
      'SELECT @@foreign_key_checks AS checks, @@time_zone AS zone, @@sql_mode AS mode';
    const { sessionId } = await adapter.beginWriteSession(DB, {
      sqlMode: 'NO_AUTO_VALUE_ON_ZERO',
      timeZone: '+00:00',
      foreignKeyChecks: false
    });
    await adapter.endWriteSession(sessionId);
    const [untouched] = await admin.query(settings);
    expect((await adapter.query(settings)).rows).toEqual(untouched);
  });

  it('ends open sessions when the adapter disconnects', async () => {
    const other = new MySQLAdapter();
    const url = new URL(MYSQL_TEST!);
    await other.connect(
      {
        id: 'ws2',
        name: 'ws2',
        dialect: 'mysql',
        host: url.hostname,
        port: Number(url.port) || 3306,
        user: url.username || 'root'
      } as ConnectionConfig,
      decodeURIComponent(url.password)
    );
    await other.beginWriteSession(DB);
    expect(other.writeSessions.size).toBe(1);
    await other.disconnect();
    expect(other.writeSessions.size).toBe(0);
  });
});
