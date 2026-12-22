// Live SQL Server check: reading `model` through Darang does not block CREATE DATABASE.
// Not run in CI. Needs:
//   MSSQL_TEST_HOST=127.0.0.1 MSSQL_TEST_PASSWORD=... npx vitest run extensions/dialect-mssql/worker/MSSQLAdapter.modelLock.integration.test.ts
// MSSQL_TEST_PORT (default 1433) and MSSQL_TEST_USER (default sa) are optional.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { sleep } from '@shared/utils/async';
import { MSSQLAdapter } from './MSSQLAdapter';

const host = process.env.MSSQL_TEST_HOST;
const password = process.env.MSSQL_TEST_PASSWORD ?? '';
const NEW_DB = 'darang_it_mssql_model_lock';

const config: ConnectionConfig = {
  id: 'mssql-model-lock-it',
  name: 'mssql-model-lock-it',
  dialect: 'mssql',
  host: host ?? '127.0.0.1',
  port: Number(process.env.MSSQL_TEST_PORT ?? 1433),
  user: process.env.MSSQL_TEST_USER ?? 'sa',
  database: 'master',
  mssqlOptions: { authType: 'sql' }
};

const dropNewDb = `IF DB_ID(N'${NEW_DB}') IS NOT NULL BEGIN ALTER DATABASE [${NEW_DB}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${NEW_DB}]; END`;

describe.skipIf(!host)('MSSQLAdapter and the model database (live)', { timeout: 60_000 }, () => {
  const adapter = new MSSQLAdapter();

  beforeAll(async () => {
    await adapter.connect(config, password);
    await adapter.query(dropNewDb, [], 'master');
  }, 60_000);

  afterAll(async () => {
    await adapter.query(dropNewDb, [], 'master');
    await adapter.disconnect();
  });

  it('keeps no connection idling in model, so CREATE DATABASE right after browsing it succeeds', async () => {
    // What a schema crawl or a user opening `model` does: catalog reads on its metadata pool.
    await adapter.getSchemas('model');

    // The pool's reaper runs every second; an idle connection left in `model` makes this fail with
    // "Could not obtain exclusive lock on database 'model'" (1807).
    await sleep(1_500);
    await expect(
      adapter.query(`CREATE DATABASE [${NEW_DB}];`, [], 'master')
    ).resolves.toBeDefined();
  });
});
