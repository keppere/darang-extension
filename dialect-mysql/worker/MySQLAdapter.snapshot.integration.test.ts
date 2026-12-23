import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mysql, { type RowDataPacket } from 'mysql2/promise';
import { MySQLAdapter } from './MySQLAdapter';
import type { ConnectionConfig } from '@shared/types/connection.types';

const MYSQL_TEST = process.env.MYSQL_TEST || process.env.MYSQL_TEST_URL;
const runIntegration = !!MYSQL_TEST;

describe.skipIf(!runIntegration)('MySQLAdapter Read Snapshot Integration', () => {
  const TEST_DB = 'darang_e2e_export_snapshot';
  let adminConn: mysql.Connection | null = null;
  let adapter: MySQLAdapter;
  let config: ConnectionConfig;
  let password = '';

  beforeAll(async () => {
    let url: URL;
    try {
      url = new URL(MYSQL_TEST!);
    } catch {
      url = new URL('mysql://root:123456@127.0.0.1:3306/darang_test');
    }

    config = {
      id: 'mysql-snapshot-test',
      name: 'MySQL Snapshot Test',
      dialect: 'mysql',
      host: url.hostname || '127.0.0.1',
      port: Number(url.port) || 3306,
      user: url.username || 'root',
      database: TEST_DB
    };
    password = decodeURIComponent(url.password || '123456');

    adminConn = await mysql.createConnection({
      host: config.host,
      port: config.port,
      user: config.user,
      password,
      connectTimeout: 5000
    });

    await adminConn.query(`DROP DATABASE IF EXISTS \`${TEST_DB}\``);
    await adminConn.query(`CREATE DATABASE \`${TEST_DB}\``);

    adapter = new MySQLAdapter();
    await adapter.connect(config, password);
  });

  afterAll(async () => {
    if (adapter) {
      await adapter.disconnect().catch(() => {});
    }
    if (adminConn) {
      await adminConn.query(`DROP DATABASE IF EXISTS \`${TEST_DB}\``).catch(() => {});
      await adminConn.end().catch(() => {});
    }
  });

  it('(a) reads through snapshot return original rows after concurrent insert/update/delete in another connection', async () => {
    await adminConn!.query(`USE \`${TEST_DB}\``);
    await adminConn!.query(
      `CREATE TABLE \`t_snapshot_a\` (
        id INT PRIMARY KEY,
        val VARCHAR(50)
      ) ENGINE=InnoDB`
    );
    await adminConn!.query(
      `INSERT INTO \`t_snapshot_a\` (id, val) VALUES (1, 'orig1'), (2, 'orig2')`
    );

    const { snapshotId } = await adapter.beginReadSnapshot!(TEST_DB);

    // Concurrently mutate in another connection (adminConn)
    await adminConn!.query(`INSERT INTO \`t_snapshot_a\` (id, val) VALUES (3, 'new3')`);
    await adminConn!.query(`UPDATE \`t_snapshot_a\` SET val = 'updated1' WHERE id = 1`);
    await adminConn!.query(`DELETE FROM \`t_snapshot_a\` WHERE id = 2`);

    // Snapshot query must see the pre-mutation snapshot
    const snapRes = await adapter.querySnapshot!<{ id: number; val: string }>(
      snapshotId,
      'SELECT id, val FROM `t_snapshot_a` ORDER BY id'
    );
    expect(snapRes.rows).toEqual([
      { id: 1, val: 'orig1' },
      { id: 2, val: 'orig2' }
    ]);

    // Normal query on adapter sees new rows
    const normalRes = await adapter.query<{ id: number; val: string }>(
      'SELECT id, val FROM `t_snapshot_a` ORDER BY id',
      [],
      TEST_DB
    );
    expect(normalRes.rows).toEqual([
      { id: 1, val: 'updated1' },
      { id: 3, val: 'new3' }
    ]);

    await adapter.endReadSnapshot!(snapshotId);
  });

  it('(b) two tables with FK: snapshot reads parent and child from same moment during concurrent insertions', async () => {
    await adminConn!.query(
      `CREATE TABLE \`t_parent\` (
        id INT PRIMARY KEY,
        name VARCHAR(50)
      ) ENGINE=InnoDB`
    );
    await adminConn!.query(
      `CREATE TABLE \`t_child\` (
        id INT PRIMARY KEY,
        parent_id INT,
        FOREIGN KEY (parent_id) REFERENCES \`t_parent\`(id)
      ) ENGINE=InnoDB`
    );

    // Initial 10 rows
    for (let i = 1; i <= 10; i++) {
      await adminConn!.query(`INSERT INTO \`t_parent\` VALUES (${i}, 'parent_${i}')`);
      await adminConn!.query(`INSERT INTO \`t_child\` VALUES (${i}, ${i})`);
    }

    const { snapshotId } = await adapter.beginReadSnapshot!(TEST_DB);

    // Another connection keeps inserting pairs
    for (let i = 11; i <= 20; i++) {
      await adminConn!.query(`INSERT INTO \`t_parent\` VALUES (${i}, 'parent_${i}')`);
      await adminConn!.query(`INSERT INTO \`t_child\` VALUES (${i}, ${i})`);
    }

    // Read parent and child through the snapshot
    const parents = await adapter.querySnapshot!<{ id: number }>(
      snapshotId,
      'SELECT id FROM `t_parent` ORDER BY id'
    );
    const children = await adapter.querySnapshot!<{ id: number; parent_id: number }>(
      snapshotId,
      'SELECT id, parent_id FROM `t_child` ORDER BY id'
    );

    expect(parents.rows.length).toBe(10);
    expect(children.rows.length).toBe(10);

    const parentIdSet = new Set(parents.rows.map(p => p.id));
    for (const child of children.rows) {
      expect(parentIdSet.has(child.parent_id)).toBe(true);
    }

    await adapter.endReadSnapshot!(snapshotId);
  });

  it('(c) endReadSnapshot releases connection, second call is no-op, and querySnapshot after end throws', async () => {
    // Warm up the pool so we know its baseline free count
    await adapter.ping();
    // mysql2 keeps its idle connections on an underscore member its typings leave out.
    const rawPool: object | undefined = adapter['pool']?.pool;
    const freeConnections = (): number => {
      const idle: { length: number } | undefined =
        rawPool && Reflect.get(rawPool, '_freeConnections');
      return idle?.length ?? 0;
    };
    const initialFree = freeConnections();

    const { snapshotId } = await adapter.beginReadSnapshot!(TEST_DB);

    // Active session holds one connection
    expect(adapter.snapshotSessions.has(snapshotId)).toBe(true);

    // End the snapshot
    await adapter.endReadSnapshot!(snapshotId);
    expect(adapter.snapshotSessions.has(snapshotId)).toBe(false);

    // Check pool connection is returned
    const afterFree = freeConnections();
    expect(afterFree).toBeGreaterThanOrEqual(initialFree);

    // Second call is a no-op
    await expect(adapter.endReadSnapshot!(snapshotId)).resolves.toBeUndefined();

    // querySnapshot after end throws
    await expect(adapter.querySnapshot!(snapshotId, 'SELECT 1')).rejects.toThrow(
      /Snapshot session .* not found or has expired/
    );
  });

  it('(d) a MyISAM table is reported in nonSnapshotTables (and an InnoDB table is not)', async () => {
    await adminConn!.query(
      `CREATE TABLE \`t_myisam\` (
        id INT
      ) ENGINE=MyISAM`
    );
    await adminConn!.query(
      `CREATE TABLE \`t_innodb_w\` (
        id INT
      ) ENGINE=InnoDB`
    );

    const { snapshotId, nonSnapshotTables } = await adapter.beginReadSnapshot!(TEST_DB);

    expect(nonSnapshotTables).toContainEqual({ name: 't_myisam', engine: 'MyISAM' });
    expect(nonSnapshotTables.some(t => t.name === 't_innodb_w')).toBe(false);
    await adapter.endReadSnapshot!(snapshotId);
  });

  it('(e) disconnect() ends open snapshots', async () => {
    const tempAdapter = new MySQLAdapter();
    await tempAdapter.connect(config, password);

    const { snapshotId } = await tempAdapter.beginReadSnapshot!(TEST_DB);
    expect(tempAdapter.snapshotSessions.has(snapshotId)).toBe(true);

    await tempAdapter.disconnect();
    expect(tempAdapter.snapshotSessions.size).toBe(0);
    expect(tempAdapter.pool).toBeNull();
  });

  it('(e2) a disconnect() that arrives while beginReadSnapshot is still setting up does not hang or leak', async () => {
    const tempAdapter = new MySQLAdapter();
    await tempAdapter.connect(config, password);
    const started = tempAdapter.beginReadSnapshot!(TEST_DB).catch(() => null);
    const disconnected = tempAdapter.disconnect();
    // both settle (a hang would trip the test timeout) and nothing is left registered
    await Promise.race([
      Promise.all([started, disconnected]),
      new Promise((_, reject) => setTimeout(() => reject(new Error('disconnect hung')), 8000))
    ]);
    expect(tempAdapter.snapshotSessions.size).toBe(0);
  }, 15000);

  it('(f) the user own query() on same adapter DURING snapshot is NOT inside snapshot', async () => {
    await adminConn!.query(
      `CREATE TABLE \`t_concurrent_user\` (
        id INT PRIMARY KEY,
        msg VARCHAR(50)
      ) ENGINE=InnoDB`
    );

    const { snapshotId } = await adapter.beginReadSnapshot!(TEST_DB);

    // The user executes a normal query() on the same adapter while snapshot is open
    await adapter.query(
      "INSERT INTO `t_concurrent_user` (id, msg) VALUES (1, 'from-user-query')",
      [],
      TEST_DB
    );

    // This query is committed and immediately visible to a third connection (adminConn)
    const [rows] = await adminConn!.query<RowDataPacket[]>(
      `SELECT * FROM \`t_concurrent_user\` WHERE id = 1`
    );
    expect(rows.length).toBe(1);
    expect(rows[0].msg).toBe('from-user-query');

    // But reads through the snapshot (which opened before the INSERT) see 0 rows
    const snapRes = await adapter.querySnapshot!<{ id: number; msg: string }>(
      snapshotId,
      'SELECT * FROM `t_concurrent_user`'
    );
    expect(snapRes.rows.length).toBe(0);

    await adapter.endReadSnapshot!(snapshotId);
  });
});
