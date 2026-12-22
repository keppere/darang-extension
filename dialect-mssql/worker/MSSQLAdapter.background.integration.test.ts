// Live SQL Server check for background query fail-fast behaviour (Msg 1222) on a default
// READ_COMMITTED_SNAPSHOT OFF database. Not run in CI (see electron/adapters/CLAUDE.md).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { BACKGROUND_LOCK_TIMEOUT_MS } from './MSSQLAdapter.core';
import { MSSQLAdapter } from './MSSQLAdapter';

const host = process.env.MSSQL_TEST_HOST;
const password = process.env.MSSQL_TEST_PASSWORD ?? '';

const configFor = (database: string): ConnectionConfig => ({
  id: `bg-it-${database}`,
  name: 'mssql-bg-it',
  dialect: 'mssql',
  host: host ?? '127.0.0.1',
  port: Number(process.env.MSSQL_TEST_PORT ?? 1433),
  user: process.env.MSSQL_TEST_USER ?? 'sa',
  database,
  mssqlOptions: { authType: 'sql' }
});

async function connected(database: string): Promise<MSSQLAdapter> {
  const adapter = new MSSQLAdapter();
  await adapter.connect(configFor(database), password);
  return adapter;
}

describe.skipIf(!host)(
  'MSSQLAdapter background reads on default RCSI-OFF database (live)',
  { timeout: 60_000 },
  () => {
    let admin: MSSQLAdapter | undefined;
    let adapter: MSSQLAdapter | undefined;
    let database = '';

    beforeEach(async () => {
      admin = await connected('master');
      database = `bg_rcsi_off_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      await admin.query(`CREATE DATABASE [${database}]`);
      adapter = await connected(database);
    });

    afterEach(async () => {
      await adapter?.disconnect().catch(() => undefined);
      adapter = undefined;
      if (admin && database) {
        await admin
          .query(
            `ALTER DATABASE [${database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${database}]`
          )
          .catch(() => undefined);
      }
      await admin?.disconnect().catch(() => undefined);
      admin = undefined;
      database = '';
    });

    it('rejects with Msg 1222 within LOCK_TIMEOUT instead of hanging, and resets LOCK_TIMEOUT afterwards', async () => {
      const rcsi = await adapter!.query<{ rcsi: boolean | number }>(
        `SELECT is_read_committed_snapshot_on AS rcsi FROM sys.databases WHERE name = DB_NAME()`,
        [],
        database
      );
      expect(Boolean(rcsi.rows[0]?.rcsi)).toBe(false);

      await adapter!.query('CREATE TABLE ct (a INT)', [], database);
      await adapter!.beginTransaction(database);
      await adapter!.query('INSERT INTO ct VALUES (1)', [], database);

      const startedAt = Date.now();
      await expect(
        adapter!.query(
          'SELECT count(*) AS n FROM ct',
          [],
          database,
          undefined,
          undefined,
          undefined,
          undefined,
          { background: true }
        )
      ).rejects.toMatchObject({
        code: 'MSSQL_1222',
        message: expect.stringMatching(/Lock request time out/i)
      });
      const elapsedMs = Date.now() - startedAt;
      expect(elapsedMs).toBeLessThan(BACKGROUND_LOCK_TIMEOUT_MS + 5_000);

      await adapter!.rollback();

      // The pooled connection must have its LOCK_TIMEOUT restored to -1 and stay usable.
      const after = await adapter!.query<{ n: number; lt: number }>(
        'SELECT count(*) AS n, @@LOCK_TIMEOUT AS lt FROM ct',
        [],
        database
      );
      expect(after.rows).toEqual([{ n: 0, lt: -1 }]);
    });
  }
);
