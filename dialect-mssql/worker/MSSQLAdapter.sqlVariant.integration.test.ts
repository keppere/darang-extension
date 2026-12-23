import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { RAW_SQL_MARKER, sqlVariantLiteralExpression } from '../shared/mssqlVariant';
import { MSSQLAdapter } from './MSSQLAdapter';

// The export's sql_variant reader against a live server (MSSQL_TEST_HOST, lab container darang-uat-mssql).
const host = process.env.MSSQL_TEST_HOST;
const password = process.env.MSSQL_TEST_PASSWORD ?? '';
const DB = process.env.MSSQL_TEST_DATABASE ?? 'tempdb';

const config: ConnectionConfig = {
  id: 'mssql-sql-variant',
  name: 'mssql-sql-variant',
  dialect: 'mssql',
  host: host ?? '127.0.0.1',
  port: Number(process.env.MSSQL_TEST_PORT ?? 1433),
  user: process.env.MSSQL_TEST_USER ?? 'sa',
  database: DB,
  mssqlOptions: { authType: 'sql' }
};

describe.skipIf(!host)(
  'sql_variant export literals against a live SQL Server',
  { timeout: 60_000 },
  () => {
    const adapter = new MSSQLAdapter();
    const run = (sql: string) => adapter.query(sql, [], DB);

    beforeAll(async () => {
      await adapter.connect(config, password);
    });

    afterAll(async () => {
      await adapter.disconnect();
    });

    it('dumps sql_variant values as typed literals that restore with the same base type and value', async () => {
      for (const t of ['it_var_src', 'it_var_dst']) {
        await run(`IF OBJECT_ID(N'dbo.${t}') IS NOT NULL DROP TABLE dbo.${t}`);
      }
      await run('CREATE TABLE dbo.it_var_src (id INT PRIMARY KEY, v SQL_VARIANT NULL)');
      // One INSERT per value: a VALUES list with several rows is first reduced to a single common type.
      const values = [
        'CAST(42 AS INT)',
        "CAST('abc''d' AS VARCHAR(10))",
        "CAST(N'日本語' AS NVARCHAR(20))",
        "CAST('2026-01-31' AS DATE)",
        "CAST('2026-01-31 10:20:30.1234567' AS DATETIME2(7))",
        'CAST(12.3400 AS DECIMAL(10,4))',
        'CAST(1 AS BIT)',
        'CAST(0xDEADBEEF AS VARBINARY(10))',
        "CAST('2026-01-31 10:20:30.5 +07:00' AS DATETIMEOFFSET(1))",
        'NULL',
        'CAST(922337203685477.5807 AS MONEY)',
        'CAST(1.5 AS FLOAT)',
        "CAST('6F9619FF-8B86-D011-B42D-00C04FC964FF' AS UNIQUEIDENTIFIER)"
      ];
      for (const [i, v] of values.entries()) {
        await run(`INSERT dbo.it_var_src (id, v) SELECT ${i + 1}, ${v}`);
      }
      await run('CREATE TABLE dbo.it_var_dst (id INT PRIMARY KEY, v SQL_VARIANT NULL)');
      const rows = (
        await run(
          `SELECT id, ${sqlVariantLiteralExpression('[v]')} AS lit FROM dbo.it_var_src ORDER BY id`
        )
      ).rows as Array<{ id: number; lit: string | null }>;
      for (const r of rows) {
        const lit = r.lit === null ? 'NULL' : r.lit.slice(RAW_SQL_MARKER.length);
        await run(`INSERT dbo.it_var_dst VALUES (${r.id}, ${lit})`);
      }
      // The typed literal states the base type, length/scale and value, so equal literals mean an equal variant.
      const probe = (t: string) =>
        run(
          `SELECT id, CONVERT(NVARCHAR(30), SQL_VARIANT_PROPERTY(v, 'BaseType')) AS bt,
                ${sqlVariantLiteralExpression('[v]')} AS lit FROM dbo.${t} ORDER BY id`
        ).then(r => r.rows);
      expect(await probe('it_var_dst')).toEqual(await probe('it_var_src'));
      for (const t of ['it_var_src', 'it_var_dst']) await run(`DROP TABLE dbo.${t}`);
    });
  }
);
