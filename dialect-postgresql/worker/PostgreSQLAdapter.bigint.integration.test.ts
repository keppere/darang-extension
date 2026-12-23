import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from 'pg';
import { PostgreSQLAdapter } from './PostgreSQLAdapter';
import type { ConnectionConfig } from '@shared/types/connection.types';

const PG_TEST_URL = process.env.PG_TEST_URL || process.env.POSTGRES_TEST_URL;
const runIntegration = !!PG_TEST_URL;

describe.skipIf(!runIntegration)('PostgreSQLAdapter — BIGINT probe integration', () => {
  let adapter: PostgreSQLAdapter;
  let adminClient: Client | null = null;
  let config: ConnectionConfig;
  let password = '';
  const TABLE_NAME = 'darang_export_gaps_a_pg';

  beforeAll(async () => {
    let url: URL;
    try {
      url = new URL(PG_TEST_URL!);
    } catch {
      url = new URL('postgresql://postgres:123456@127.0.0.1:5432/darang_test');
    }

    config = {
      id: 'pg-bigint-test',
      name: 'PostgreSQL Bigint Test',
      dialect: 'postgresql',
      host: url.hostname || '127.0.0.1',
      port: Number(url.port) || 5432,
      user: url.username || 'postgres',
      database: url.pathname.replace(/^\//, '') || 'darang_test'
    };
    password = decodeURIComponent(url.password || '123456');

    adminClient = new Client({
      host: config.host,
      port: config.port,
      user: config.user,
      password,
      database: config.database
    });
    await adminClient.connect();

    await adminClient.query(`DROP TABLE IF EXISTS "${TABLE_NAME}"`);

    adapter = new PostgreSQLAdapter();
    await adapter.connect(config, password);
  });

  afterAll(async () => {
    if (adminClient) {
      await adminClient.query(`DROP TABLE IF EXISTS "${TABLE_NAME}"`).catch(() => {});
      await adminClient.end().catch(() => {});
    }
    if (adapter) {
      await adapter.disconnect().catch(() => {});
    }
  });

  it('probes how PostgreSQL int8 and int4 arrive through adapter.query', async () => {
    await adminClient!.query(`
      CREATE TABLE "${TABLE_NAME}" (
        id BIGINT PRIMARY KEY,
        int4_col INT,
        val VARCHAR(50)
      )
    `);

    await adminClient!.query(`
      INSERT INTO "${TABLE_NAME}" (id, int4_col, val) VALUES
        (7, 7, 'small'),
        (9007199254740992, 1, 'unsafe_2to53'),
        (9007199254740993, 2, 'unsafe_2to53_plus_1'),
        (9007199254740994, 3, 'unsafe_2to53_plus_2')
    `);

    const result = await adapter.query<{ id: string | number; int4_col: number; val: string }>(
      `SELECT id, int4_col, val FROM "${TABLE_NAME}" ORDER BY id ASC`
    );

    expect(result.rows).toHaveLength(4);

    // int4 arrives as a JavaScript number
    expect(result.rows[0].int4_col).toBe(7);
    expect(typeof result.rows[0].int4_col).toBe('number');

    // pg returns ALL int8 (BIGINT) as strings by default in node-pg
    expect(result.rows[0].id).toBe('7');
    expect(typeof result.rows[0].id).toBe('string');

    // Unsafe integers arrive as digit strings
    expect(result.rows[1].id).toBe('9007199254740992');
    expect(typeof result.rows[1].id).toBe('string');

    expect(result.rows[2].id).toBe('9007199254740993');
    expect(typeof result.rows[2].id).toBe('string');

    expect(result.rows[3].id).toBe('9007199254740994');
    expect(typeof result.rows[3].id).toBe('string');
  });

  it('UPDATE ... WHERE pk = <digit string> updates exactly one row', async () => {
    const updateRes = await adapter.updateRow(
      config.database!,
      TABLE_NAME,
      { id: '9007199254740993' },
      { val: 'updated_pg' }
    );

    expect(updateRes.affectedRows).toBe(1);

    const checkRes = await adapter.query<{ id: string; val: string }>(
      `SELECT id, val FROM "${TABLE_NAME}" WHERE id IN (9007199254740992, 9007199254740993, 9007199254740994) ORDER BY id ASC`
    );

    expect(checkRes.rows).toEqual([
      { id: '9007199254740992', val: 'unsafe_2to53' },
      { id: '9007199254740993', val: 'updated_pg' },
      { id: '9007199254740994', val: 'unsafe_2to53_plus_2' }
    ]);
  });
});
