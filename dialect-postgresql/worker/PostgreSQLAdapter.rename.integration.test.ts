// Live check of renaming a database that is open in Darang. Not run in CI. Needs PG_TEST_URL (a role with CREATEDB).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Client } from 'pg';
import { PostgreSQLAdapter } from './PostgreSQLAdapter';
import type { ConnectionConfig } from '@shared/types/connection.types';

const url = process.env.PG_TEST_URL ? new URL(process.env.PG_TEST_URL) : undefined;
const password = decodeURIComponent(url?.password ?? '');

function configFor(database: string): ConnectionConfig {
  return {
    id: 'pg-rename-it',
    name: 'pg-rename-it',
    dialect: 'postgresql',
    host: url?.hostname ?? '127.0.0.1',
    port: Number(url?.port || 5432),
    user: url?.username ?? 'postgres',
    database
  };
}

describe.skipIf(!url)('PostgreSQLAdapter renames an open database (live)', () => {
  let admin: PostgreSQLAdapter;
  let adapter: PostgreSQLAdapter;
  let oldName = '';
  let newName = '';

  beforeEach(async () => {
    oldName = `darang_rename_${Date.now().toString(36)}`;
    newName = `${oldName}_new`;
    admin = new PostgreSQLAdapter();
    await admin.connect(configFor('postgres'), password);
    await admin.createDatabase(oldName);
    adapter = new PostgreSQLAdapter();
  });

  afterEach(async () => {
    await adapter.disconnect();
    for (const name of [oldName, newName]) {
      await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    }
    await admin.disconnect();
  });

  async function openTable(): Promise<void> {
    await adapter.query('CREATE TABLE items (id int PRIMARY KEY)', [], oldName);
    await adapter.query('INSERT INTO items VALUES (1), (2)', [], oldName);
    await adapter.query('SELECT * FROM items', [], `${oldName}::public`);
  }

  it.each(['the configured database', 'another database'])(
    'renames it when it is %s',
    async which => {
      const configured = which === 'another database' ? 'postgres' : oldName;
      await adapter.connect(configFor(configured), password);
      await openTable();

      await adapter.editDatabase(oldName, newName);

      expect(adapter.currentDatabase).toBe(newName);
      expect(adapter.config?.database).toBe(configured === oldName ? newName : configured);
      expect(await adapter.getDatabases()).toContain(newName);
      const rows = await adapter.query(
        'SELECT id FROM items ORDER BY id',
        [],
        `${newName}::public`
      );
      expect(rows.rows).toEqual([{ id: 1 }, { id: 2 }]);
      const unqualified = await adapter.query<{ db: string }>('SELECT current_database() AS db');
      expect(unqualified.rows).toEqual([{ db: newName }]);
    }
  );

  it('answers queries that arrive during the rename from the renamed database', async () => {
    await adapter.connect(configFor(oldName), password);
    await openTable();

    const rename = adapter.editDatabase(oldName, newName);
    const during = await Promise.all(
      [oldName, `${oldName}::public`, undefined].map(database =>
        adapter.query<{ db: string }>('SELECT current_database() AS db FROM items', [], database)
      )
    );
    await rename;

    expect(during.map(result => result.rows[0])).toEqual(Array(3).fill({ db: newName }));
  });

  it('refuses while another client is connected, leaves that client alone and keeps the old name usable', async () => {
    await adapter.connect(configFor(oldName), password);
    await openTable();
    const other = new Client({ ...configFor(oldName), password });
    await other.connect();
    try {
      await expect(adapter.editDatabase(oldName, newName)).rejects.toThrow(
        /other sessions are connected to it/
      );
      expect((await other.query('SELECT 1 AS one')).rows).toEqual([{ one: 1 }]);
      expect(adapter.currentDatabase).toBe(oldName);
      expect((await adapter.query('SELECT id FROM items', [], oldName)).rows).toHaveLength(2);
    } finally {
      await other.end();
    }
  }, 20_000);
});
