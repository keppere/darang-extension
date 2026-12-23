// Live SQL Server checks for per-query cancel and row cap.
// Not run in CI (see electron/adapters/CLAUDE.md). Needs the UAT seed loaded and:
//   MSSQL_TEST_HOST=127.0.0.1 MSSQL_TEST_PASSWORD=... npx vitest run electron/adapters/mssql/MSSQLAdapter.cancel.integration.test.ts
// MSSQL_TEST_PORT (default 1433) and MSSQL_TEST_USER (default sa) are optional.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { MSSQLAdapter } from './MSSQLAdapter';

const host = process.env.MSSQL_TEST_HOST;
const password = process.env.MSSQL_TEST_PASSWORD ?? '';
const DB = 'darang_uat_mssql';

const config: ConnectionConfig = {
  id: 'mssql-cancel-it',
  name: 'mssql-cancel-it',
  dialect: 'mssql',
  host: host ?? '127.0.0.1',
  port: Number(process.env.MSSQL_TEST_PORT ?? 1433),
  user: process.env.MSSQL_TEST_USER ?? 'sa',
  database: DB,
  mssqlOptions: { authType: 'sql' }
};

describe.skipIf(!host)(
  'MSSQLAdapter per-query cancel and maxRows (live)',
  { timeout: 60_000 },
  () => {
    const adapter = new MSSQLAdapter();

    beforeAll(async () => {
      await adapter.connect(config, password);
    }, 60_000);

    afterAll(async () => {
      await adapter.disconnect();
    });

    describe('per-query cancel', () => {
      it("cancels WAITFOR DELAY '00:00:30' by id while another query completes", async () => {
        const slowId = 'slow-waitfor-1';
        const fastId = 'fast-sibling-1';

        const slowPromise = adapter.query(
          "WAITFOR DELAY '00:00:30';",
          [],
          DB,
          undefined,
          undefined,
          undefined,
          undefined,
          { queryId: slowId }
        );

        // Brief delay to ensure slow statement has reached the server
        await new Promise(resolve => setTimeout(resolve, 500));

        const fastPromise = adapter.query(
          'SELECT 1 AS sibling;',
          [],
          DB,
          undefined,
          undefined,
          undefined,
          undefined,
          { queryId: fastId }
        );

        const cancelResult = await adapter.cancelQuery(slowId);
        expect(cancelResult).toBe(true);

        await expect(slowPromise).rejects.toMatchObject({
          code: 'ECANCEL'
        });

        const fastResult = await fastPromise;
        expect(fastResult.rows).toEqual([{ sibling: 1 }]);
      });
    });

    describe('maxRows row cap', () => {
      it('stops reading at maxRows: 100 on a SELECT TOP 100000 and sets truncated: true', async () => {
        // Generate 100,000 rows on SQL Server using cross join of tally tables
        const sql = `
        WITH
          E1(N) AS (SELECT 1 UNION ALL SELECT 1 UNION ALL SELECT 1 UNION ALL SELECT 1 UNION ALL SELECT 1
                    UNION ALL SELECT 1 UNION ALL SELECT 1 UNION ALL SELECT 1 UNION ALL SELECT 1 UNION ALL SELECT 1),
          E2(N) AS (SELECT 1 FROM E1 a, E1 b),
          E4(N) AS (SELECT 1 FROM E2 a, E2 b),
          Tally(N) AS (SELECT ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) FROM E4)
        SELECT TOP (100000) N FROM Tally;
      `;

        const result = await adapter.query(
          sql,
          [],
          DB,
          undefined,
          undefined,
          undefined,
          undefined,
          { maxRows: 100 }
        );

        expect(result.rows.length).toBe(100);
        expect(result.rowCount).toBe(100);
        expect(result.truncated).toBe(true);
      });

      it('a cap equal to the row count is not truncated', async () => {
        const result = await adapter.query(
          `WITH T(N) AS (SELECT 1 UNION ALL SELECT N + 1 FROM T WHERE N < 100) SELECT N FROM T`,
          [],
          DB,
          undefined,
          undefined,
          undefined,
          undefined,
          { maxRows: 100 }
        );

        expect(result.rows.length).toBe(100);
        expect(result.truncated).toBeUndefined();
      });

      it('delivers at most maxRows rows to onRowBatch and sets truncated: true', async () => {
        const sql = `
        WITH
          E1(N) AS (SELECT 1 UNION ALL SELECT 1 UNION ALL SELECT 1 UNION ALL SELECT 1 UNION ALL SELECT 1
                    UNION ALL SELECT 1 UNION ALL SELECT 1 UNION ALL SELECT 1 UNION ALL SELECT 1 UNION ALL SELECT 1),
          E2(N) AS (SELECT 1 FROM E1 a, E1 b),
          E4(N) AS (SELECT 1 FROM E2 a, E2 b),
          Tally(N) AS (SELECT ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) FROM E4)
        SELECT TOP (1000) N FROM Tally;
      `;

        const batches: Record<string, unknown>[][] = [];
        const onRowBatch = (batch: Record<string, unknown>[]) => {
          batches.push([...batch]);
        };

        const result = await adapter.query(
          sql,
          [],
          DB,
          onRowBatch,
          undefined,
          undefined,
          undefined,
          { maxRows: 50 }
        );

        const totalRows = batches.reduce((sum, b) => sum + b.length, 0);
        expect(totalRows).toBe(50);
        expect(result.rows).toEqual([]);
        expect(result.rowCount).toBe(50);
        expect(result.truncated).toBe(true);
      });
    });
  }
);
