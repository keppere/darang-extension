import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mysql from 'mysql2/promise';
import { MySQLAdapter } from './MySQLAdapter';
import type { ConnectionConfig } from '@shared/types/connection.types';

const MYSQL_TEST = process.env.MYSQL_TEST || process.env.MYSQL_TEST_URL;
const runIntegration = !!MYSQL_TEST;

describe.skipIf(!runIntegration)('MySQLAdapter — exact BIGINT, BIT, DECIMAL integration', () => {
  let adapter: MySQLAdapter;
  let adminConn: mysql.Connection | null = null;
  let config: ConnectionConfig;
  let password = '';
  const testDb = 'darang_test';

  const T_UNSIGNED = 'darang_export_gaps_a_pk_unsigned';
  const T_SIGNED = 'darang_export_gaps_a_pk_signed';
  const T_BIT = 'darang_export_gaps_a_bit';
  const T_DECIMAL = 'darang_export_gaps_a_decimal';

  beforeAll(async () => {
    let url: URL;
    try {
      url = new URL(MYSQL_TEST!);
    } catch {
      url = new URL('mysql://root:123456@127.0.0.1:3306/darang_test');
    }

    const dbName = url.pathname.replace(/^\//, '') || testDb;

    config = {
      id: 'mysql-bigint-test',
      name: 'MySQL Bigint Test',
      dialect: 'mysql',
      host: url.hostname || '127.0.0.1',
      port: Number(url.port) || 3306,
      user: url.username || 'root',
      database: dbName
    };
    password = decodeURIComponent(url.password || '123456');

    adminConn = await mysql.createConnection({
      host: config.host,
      port: config.port,
      user: config.user,
      password,
      database: dbName,
      connectTimeout: 5000,
      supportBigNumbers: true,
      bigNumberStrings: false
    });

    // Cleanup any existing scratch tables
    await adminConn.query(`DROP TABLE IF EXISTS \`${T_UNSIGNED}\``);
    await adminConn.query(`DROP TABLE IF EXISTS \`${T_SIGNED}\``);
    await adminConn.query(`DROP TABLE IF EXISTS \`${T_BIT}\``);
    await adminConn.query(`DROP TABLE IF EXISTS \`${T_DECIMAL}\``);

    adapter = new MySQLAdapter();
    await adapter.connect(config, password);
  });

  afterAll(async () => {
    if (adminConn) {
      await adminConn.query(`DROP TABLE IF EXISTS \`${T_UNSIGNED}\``).catch(() => {});
      await adminConn.query(`DROP TABLE IF EXISTS \`${T_SIGNED}\``).catch(() => {});
      await adminConn.query(`DROP TABLE IF EXISTS \`${T_BIT}\``).catch(() => {});
      await adminConn.query(`DROP TABLE IF EXISTS \`${T_DECIMAL}\``).catch(() => {});
      await adminConn.end().catch(() => {});
    }
    if (adapter) {
      await adapter.disconnect().catch(() => {});
    }
  });

  it('reads BIGINT UNSIGNED primary keys: small as number, unsafe as digit string', async () => {
    await adminConn!.query(`
      CREATE TABLE \`${T_UNSIGNED}\` (
        id BIGINT UNSIGNED PRIMARY KEY,
        label VARCHAR(50)
      ) ENGINE=InnoDB
    `);

    // Insert 7, 9007199254740992, 9007199254740993, 9007199254740994, 18446744073709551615
    await adminConn!.query(`
      INSERT INTO \`${T_UNSIGNED}\` (id, label) VALUES
        (7, 'small'),
        (9007199254740992, 'unsafe_2to53'),
        (9007199254740993, 'unsafe_2to53_plus_1'),
        (9007199254740994, 'unsafe_2to53_plus_2'),
        (18446744073709551615, 'max_u64')
    `);

    const result = await adapter.query<{ id: number | string; label: string }>(
      `SELECT id, label FROM \`${T_UNSIGNED}\` ORDER BY id ASC`
    );

    expect(result.rows).toHaveLength(5);

    expect(result.rows[0].id).toBe(7);
    expect(typeof result.rows[0].id).toBe('number');

    expect(result.rows[1].id).toBe('9007199254740992');
    expect(typeof result.rows[1].id).toBe('string');

    expect(result.rows[2].id).toBe('9007199254740993');
    expect(typeof result.rows[2].id).toBe('string');

    expect(result.rows[3].id).toBe('9007199254740994');
    expect(typeof result.rows[3].id).toBe('string');

    expect(result.rows[4].id).toBe('18446744073709551615');
    expect(typeof result.rows[4].id).toBe('string');
  });

  it('reads signed BIGINT primary keys: small as number, unsafe as digit string', async () => {
    await adminConn!.query(`
      CREATE TABLE \`${T_SIGNED}\` (
        id BIGINT PRIMARY KEY,
        label VARCHAR(50)
      ) ENGINE=InnoDB
    `);

    await adminConn!.query(`
      INSERT INTO \`${T_SIGNED}\` (id, label) VALUES
        (7, 'small'),
        (9007199254740992, 'unsafe_2to53'),
        (9007199254740993, 'unsafe_2to53_plus_1'),
        (9007199254740994, 'unsafe_2to53_plus_2')
    `);

    const result = await adapter.query<{ id: number | string; label: string }>(
      `SELECT id, label FROM \`${T_SIGNED}\` ORDER BY id ASC`
    );

    expect(result.rows).toHaveLength(4);
    expect(result.rows[0].id).toBe(7);
    expect(typeof result.rows[0].id).toBe('number');

    expect(result.rows[1].id).toBe('9007199254740992');
    expect(typeof result.rows[1].id).toBe('string');

    expect(result.rows[2].id).toBe('9007199254740993');
    expect(typeof result.rows[2].id).toBe('string');

    expect(result.rows[3].id).toBe('9007199254740994');
    expect(typeof result.rows[3].id).toBe('string');
  });

  it('UPDATE ... WHERE pk = <digit string> through adapter DML changes exactly one row', async () => {
    const updateRes = await adapter.updateRow(
      config.database!,
      T_UNSIGNED,
      { id: '9007199254740993' },
      { label: 'updated_exactly_one' }
    );

    expect(updateRes.affectedRows).toBe(1);

    // Verify row 9007199254740993 was updated, but neighbor 9007199254740994 and 9007199254740992 were NOT
    const checkRes = await adapter.query<{ id: string; label: string }>(
      `SELECT id, label FROM \`${T_UNSIGNED}\` WHERE id IN ('9007199254740992', '9007199254740993', '9007199254740994') ORDER BY id ASC`
    );

    expect(checkRes.rows).toEqual([
      { id: '9007199254740992', label: 'unsafe_2to53' },
      { id: '9007199254740993', label: 'updated_exactly_one' },
      { id: '9007199254740994', label: 'unsafe_2to53_plus_2' }
    ]);
  });

  it('reads BIT(1), BIT(8) and BIT(64) all-ones as unsigned integers', async () => {
    await adminConn!.query(`
      CREATE TABLE \`${T_BIT}\` (
        id INT PRIMARY KEY,
        b1 BIT(1),
        b8 BIT(8),
        b64 BIT(64)
      ) ENGINE=InnoDB
    `);

    await adminConn!.query(`
      INSERT INTO \`${T_BIT}\` (id, b1, b8, b64) VALUES (
        1,
        b'1',
        b'11111111',
        b'1111111111111111111111111111111111111111111111111111111111111111'
      )
    `);

    const result = await adapter.query<{ id: number; b1: number; b8: number; b64: string }>(
      `SELECT id, b1, b8, b64 FROM \`${T_BIT}\` WHERE id = 1`
    );

    expect(result.rows).toHaveLength(1);
    const row = result.rows[0];

    // BIT(1) all-ones: 1 (number)
    expect(row.b1).toBe(1);
    expect(typeof row.b1).toBe('number');

    // BIT(8) all-ones: 255 (number)
    expect(row.b8).toBe(255);
    expect(typeof row.b8).toBe('number');

    // BIT(64) all-ones: '18446744073709551615' (string above 2^53)
    expect(row.b64).toBe('18446744073709551615');
    expect(typeof row.b64).toBe('string');
  });

  it('edits a BIT(1) from the grid-style value "1"', async () => {
    // Insert row with b1 = 0
    await adminConn!.query(`
      INSERT INTO \`${T_BIT}\` (id, b1, b8, b64) VALUES (
        2,
        b'0',
        b'0',
        b'0'
      )
    `);

    // Edit from grid text '1'
    const updateRes = await adapter.updateRow(config.database!, T_BIT, { id: 2 }, { b1: '1' });
    expect(updateRes.affectedRows).toBe(1);

    const checkRes = await adapter.query<{ id: number; b1: number }>(
      `SELECT id, b1 FROM \`${T_BIT}\` WHERE id = 2`
    );
    expect(checkRes.rows[0].b1).toBe(1);
    expect(typeof checkRes.rows[0].b1).toBe('number');
  });

  it('preserves DECIMAL(10,2) as text ("12.50")', async () => {
    await adminConn!.query(`
      CREATE TABLE \`${T_DECIMAL}\` (
        id INT PRIMARY KEY,
        price DECIMAL(10,2)
      ) ENGINE=InnoDB
    `);

    await adminConn!.query(`
      INSERT INTO \`${T_DECIMAL}\` (id, price) VALUES (1, 12.50)
    `);

    const result = await adapter.query<{ id: number; price: string }>(
      `SELECT id, price FROM \`${T_DECIMAL}\` WHERE id = 1`
    );

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].price).toBe('12.50');
    expect(typeof result.rows[0].price).toBe('string');
  });
});
