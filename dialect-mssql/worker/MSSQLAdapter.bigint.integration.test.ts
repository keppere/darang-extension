import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { MSSQLAdapter } from './MSSQLAdapter';

const host = process.env.MSSQL_TEST_HOST;
const password = process.env.MSSQL_TEST_PASSWORD ?? '';
const DB = process.env.MSSQL_TEST_DATABASE ?? 'tempdb';

const config: ConnectionConfig = {
  id: 'mssql-bigint-probe',
  name: 'mssql-bigint-probe',
  dialect: 'mssql',
  host: host ?? '127.0.0.1',
  port: Number(process.env.MSSQL_TEST_PORT ?? 1433),
  user: process.env.MSSQL_TEST_USER ?? 'sa',
  database: DB,
  mssqlOptions: { authType: 'sql' }
};

describe.skipIf(!host)('MSSQLAdapter — BIGINT probe integration', { timeout: 60_000 }, () => {
  const adapter = new MSSQLAdapter();
  const TABLE_NAME = 'darang_export_gaps_a_mssql';

  beforeAll(async () => {
    await adapter.connect(config, password);
    await adapter.query(
      `IF OBJECT_ID('${TABLE_NAME}', 'U') IS NOT NULL DROP TABLE [${TABLE_NAME}]`
    );
  }, 60_000);

  afterAll(async () => {
    try {
      await adapter.query(
        `IF OBJECT_ID('${TABLE_NAME}', 'U') IS NOT NULL DROP TABLE [${TABLE_NAME}]`
      );
    } catch {
      // ignore
    }
    await adapter.disconnect();
  });

  it('probes how SQL Server BIGINT and INT arrive through adapter.query', async () => {
    await adapter.query(`
      CREATE TABLE [${TABLE_NAME}] (
        id BIGINT PRIMARY KEY,
        int_col INT,
        val NVARCHAR(50)
      )
    `);

    await adapter.query(`
      INSERT INTO [${TABLE_NAME}] (id, int_col, val) VALUES
        (7, 7, 'small'),
        (9007199254740992, 1, 'unsafe_2to53'),
        (9007199254740993, 2, 'unsafe_2to53_plus_1'),
        (9007199254740994, 3, 'unsafe_2to53_plus_2')
    `);

    const result = await adapter.query<{ id: string | number; int_col: number; val: string }>(
      `SELECT id, int_col, val FROM [${TABLE_NAME}] ORDER BY id ASC`
    );

    expect(result.rows).toHaveLength(4);

    // INT arrives as a JavaScript number
    expect(result.rows[0].int_col).toBe(7);
    expect(typeof result.rows[0].int_col).toBe('number');

    // Tedious returns BIGINT as text strings
    expect(result.rows[0].id).toBe('7');
    expect(typeof result.rows[0].id).toBe('string');

    expect(result.rows[1].id).toBe('9007199254740992');
    expect(typeof result.rows[1].id).toBe('string');

    expect(result.rows[2].id).toBe('9007199254740993');
    expect(typeof result.rows[2].id).toBe('string');

    expect(result.rows[3].id).toBe('9007199254740994');
    expect(typeof result.rows[3].id).toBe('string');
  });

  it('UPDATE ... WHERE pk = <digit string> updates exactly one row', async () => {
    const updateRes = await adapter.updateRow(
      DB,
      TABLE_NAME,
      { id: '9007199254740993' },
      { val: 'updated_mssql' }
    );

    expect(updateRes.affectedRows).toBe(1);

    const checkRes = await adapter.query<{ id: string; val: string }>(
      `SELECT id, val FROM [${TABLE_NAME}] WHERE id IN (9007199254740992, 9007199254740993, 9007199254740994) ORDER BY id ASC`
    );

    expect(checkRes.rows).toEqual([
      { id: '9007199254740992', val: 'unsafe_2to53' },
      { id: '9007199254740993', val: 'updated_mssql' },
      { id: '9007199254740994', val: 'unsafe_2to53_plus_2' }
    ]);
  });
});
