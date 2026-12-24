// Live check of dropping a database that is open in Darang. Not run in CI (see ../CLAUDE.md).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { MSSQLAdapter } from './MSSQLAdapter';

const host = process.env.MSSQL_TEST_HOST;
const password = process.env.MSSQL_TEST_PASSWORD ?? '';

const configFor = (database: string): ConnectionConfig => ({
  id: 'mssql-drop-it',
  name: 'mssql-drop-it',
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

describe.skipIf(!host)('MSSQLAdapter drops an open database (live)', { timeout: 60_000 }, () => {
  let admin: MSSQLAdapter;
  let adapter: MSSQLAdapter;
  let name = '';

  const inTab = (sql: string, database = name) =>
    adapter.query(sql, [], database, undefined, undefined, undefined, undefined, {
      sessionKey: 'tab-1'
    });
  const exists = async () => (await admin.getDatabases()).includes(name);

  beforeEach(async () => {
    name = `darang_drop_${Date.now().toString(36)}`;
    admin = await connected('master');
    await admin.createDatabase(name);
    adapter = await connected(name);
    await adapter.query('CREATE TABLE items (id int PRIMARY KEY)', [], name);
    await adapter.query('INSERT INTO items VALUES (1), (2)', [], name);
  });

  afterEach(async () => {
    await adapter.disconnect();
    await admin.query(
      `IF DB_ID('${name}') IS NOT NULL BEGIN ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${name}]; END`
    );
    await admin.disconnect();
  });

  it('drops it with a table open (a pooled connection)', async () => {
    await adapter.query('SELECT * FROM items', [], `${name}::dbo`);

    await adapter.dropDatabase(name);

    expect(await exists()).toBe(false);
  });

  it('drops it with a query tab open, and the tab still works elsewhere', async () => {
    await inTab('SELECT id FROM items');

    await adapter.dropDatabase(name);

    expect(await exists()).toBe(false);
    expect((await inTab('SELECT DB_NAME() AS db', 'master')).rows).toEqual([{ db: 'master' }]);
  });

  it('refuses to drop master, and stays usable', async () => {
    await expect(adapter.dropDatabase('master')).rejects.toThrow(/^Cannot change "master"/);

    expect((await adapter.query('SELECT DB_NAME() AS db', [], 'master')).rows).toHaveLength(1);
  });

  it('refuses while a query tab has a transaction open, and keeps that transaction', async () => {
    await inTab('BEGIN TRAN; INSERT INTO items VALUES (3);');

    await expect(adapter.dropDatabase(name)).rejects.toThrow(
      /still running a query or a transaction/
    );

    expect((await inTab('SELECT id FROM items')).rows).toHaveLength(3);
    await inTab('COMMIT');
    await adapter.dropDatabase(name);
    expect(await exists()).toBe(false);
  });
});
