// Live check of renaming a database that is open in Darang. Not run in CI (see electron/adapters/CLAUDE.md).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { MSSQLAdapter } from './MSSQLAdapter';

const host = process.env.MSSQL_TEST_HOST;
const password = process.env.MSSQL_TEST_PASSWORD ?? '';

const configFor = (database: string): ConnectionConfig => ({
  id: 'mssql-rename-it',
  name: 'mssql-rename-it',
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

describe.skipIf(!host)('MSSQLAdapter renames an open database (live)', { timeout: 60_000 }, () => {
  let admin: MSSQLAdapter;
  let adapter: MSSQLAdapter;
  let oldName = '';
  let newName = '';

  beforeEach(async () => {
    oldName = `darang_rename_${Date.now().toString(36)}`;
    newName = `${oldName}_new`;
    admin = await connected('master');
    await admin.createDatabase(oldName);
    adapter = await connected(oldName);
    await adapter.query('CREATE TABLE items (id int PRIMARY KEY)', [], oldName);
    await adapter.query('INSERT INTO items VALUES (1), (2)', [], oldName);
  });

  afterEach(async () => {
    await adapter.disconnect();
    for (const name of [oldName, newName]) {
      await admin.query(
        `IF DB_ID('${name}') IS NOT NULL BEGIN ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${name}]; END`
      );
    }
    await admin.disconnect();
  });

  it('renames it with a table open (a pooled connection)', async () => {
    await adapter.query('SELECT * FROM items', [], `${oldName}::dbo`);

    await adapter.editDatabase(oldName, newName);

    expect(await adapter.getDatabases()).toContain(newName);
    const unqualified = await adapter.query<{ db: string }>('SELECT DB_NAME() AS db');
    expect(unqualified.rows).toEqual([{ db: newName }]);
    expect((await adapter.query('SELECT id FROM items', [], newName)).rows).toHaveLength(2);
  });

  it('renames it with a query tab open, and the tab keeps its temp tables', async () => {
    const tab = { sessionKey: 'tab-1' };
    const inTab = (sql: string, database: string) =>
      adapter.query(sql, [], database, undefined, undefined, undefined, undefined, tab);
    await inTab('SELECT id INTO #kept FROM items', oldName);

    await adapter.editDatabase(oldName, newName);

    expect((await inTab('SELECT id FROM #kept', newName)).rows).toHaveLength(2);
    expect((await inTab('SELECT id FROM items', newName)).rows).toHaveLength(2);
  });

  it('answers queries that arrive during the rename from the renamed database', async () => {
    const rename = adapter.editDatabase(oldName, newName);
    const during = await Promise.all(
      [oldName, `${oldName}::dbo`, undefined].map(database =>
        adapter.query<{ db: string }>('SELECT DB_NAME() AS db', [], database)
      )
    );
    await rename;

    expect(during.map(result => result.rows[0])).toEqual(Array(3).fill({ db: newName }));
  });

  it('changes the collation with a table open', async () => {
    await adapter.query('SELECT * FROM items', [], oldName);

    await adapter.editDatabase(oldName, oldName, 'Latin1_General_BIN2');

    const res = await admin.query<{ c: string }>(
      `SELECT CAST(DATABASEPROPERTYEX('${oldName}', 'Collation') AS NVARCHAR(128)) AS c`
    );
    expect(res.rows).toEqual([{ c: 'Latin1_General_BIN2' }]);
  });

  it('refuses while another client is connected, and leaves that client alone', async () => {
    const other = await connected(oldName);
    try {
      await other.query('SELECT 1 AS one', [], oldName);
      await expect(adapter.editDatabase(oldName, newName)).rejects.toThrow(
        /other sessions are connected to it/
      );
      expect((await other.query('SELECT 1 AS one', [], oldName)).rows).toHaveLength(1);
      expect((await adapter.query('SELECT id FROM items', [], oldName)).rows).toHaveLength(2);
    } finally {
      await other.disconnect();
    }
  });
});
