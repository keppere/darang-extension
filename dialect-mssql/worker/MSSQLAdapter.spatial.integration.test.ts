// 1.6.0 UAT R-3 on a live server: spatial and hierarchyid values read as text, and sized integer columns are named by their size.
//   MSSQL_TEST_HOST=127.0.0.1 MSSQL_TEST_PASSWORD=... npx vitest run extensions/dialect-mssql/worker/MSSQLAdapter.spatial.integration.test.ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { MSSQLAdapter } from './MSSQLAdapter';

const host = process.env.MSSQL_TEST_HOST;
const password = process.env.MSSQL_TEST_PASSWORD ?? '';

const config: ConnectionConfig = {
  id: 'mssql-spatial-probe',
  name: 'mssql-spatial-probe',
  dialect: 'mssql',
  host: host ?? '127.0.0.1',
  port: Number(process.env.MSSQL_TEST_PORT ?? 1433),
  user: process.env.MSSQL_TEST_USER ?? 'sa',
  database: process.env.MSSQL_TEST_DATABASE ?? 'tempdb',
  mssqlOptions: { authType: 'sql' }
};

describe.skipIf(!host)('MSSQLAdapter: spatial and sized types', { timeout: 60_000 }, () => {
  const adapter = new MSSQLAdapter();

  beforeAll(async () => {
    await adapter.connect(config, password);
  }, 60_000);

  afterAll(async () => {
    await adapter.disconnect();
  });

  it('reads geography and geometry as .ToString() does', async () => {
    const res = await adapter.query<{ g: string; m: string; t: string }>(
      `SELECT geography::STGeomFromText('LINESTRING(-122.36 47.656, -122.343 47.656)', 4326) AS g,
              geometry::STGeomFromText('POLYGON((0 0, 10 0, 10 10, 0 0))', 0) AS m,
              geography::STGeomFromText('LINESTRING(-122.36 47.656, -122.343 47.656)', 4326).ToString() AS t`
    );
    expect(res.rows[0].g).toBe(res.rows[0].t);
    expect(res.rows[0].m).toBe('POLYGON ((0 0, 10 0, 10 10, 0 0))');
  });

  it('names nullable integer columns by their size', async () => {
    const res = await adapter.query(
      `SELECT CAST(NULL AS smallint) AS s, CAST(NULL AS bigint) AS b, CAST(NULL AS real) AS r, CAST(NULL AS int) AS i`
    );
    expect(res.fields.map(field => field.type)).toEqual(['SMALLINT', 'BIGINT', 'REAL', 'INT']);
  });

  it('reads hierarchyid as .ToString() does', async () => {
    const res = await adapter.query<{ h: string; t: string }>(
      `WITH n AS (SELECT TOP (400) ROW_NUMBER() OVER (ORDER BY (SELECT 1)) AS i FROM sys.all_objects a CROSS JOIN sys.all_objects b),
       p AS (SELECT hierarchyid::Parse('/' + CAST(i * i * 37 - 2000 AS varchar(20)) + '.' + CAST(i % 9 AS varchar(2)) + '/'
                    + CAST(POWER(CAST(3 AS bigint), i % 30) AS varchar(30)) + '/') AS h FROM n)
       SELECT h, h.ToString() AS t FROM p`
    );
    expect(res.rows).toHaveLength(400);
    for (const row of res.rows) expect(row.h).toBe(row.t);
  });
});
