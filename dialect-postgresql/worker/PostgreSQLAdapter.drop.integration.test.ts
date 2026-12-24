// Live check of dropping a database that is open in Darang. Not run in CI. Needs PG_TEST_URL (a role with CREATEDB).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Client } from 'pg';
import { PostgreSQLAdapter } from './PostgreSQLAdapter';
import type { ConnectionConfig } from '@shared/types/connection.types';

const url = process.env.PG_TEST_URL ? new URL(process.env.PG_TEST_URL) : undefined;
const password = decodeURIComponent(url?.password ?? '');

function configFor(database: string): ConnectionConfig {
  return {
    id: 'pg-drop-it',
    name: 'pg-drop-it',
    dialect: 'postgresql',
    host: url?.hostname ?? '127.0.0.1',
    port: Number(url?.port || 5432),
    user: url?.username ?? 'postgres',
    database
  };
}

const STILL_RUNNING = /Darang is still running a query or a transaction/;

describe.skipIf(!url)(
  'PostgreSQLAdapter drops an open database (live)',
  { timeout: 20_000 },
  () => {
    let admin: PostgreSQLAdapter;
    let adapter: PostgreSQLAdapter;
    let name = '';

    const exists = async () => (await admin.getDatabases()).includes(name);

    beforeEach(async () => {
      name = `darang_drop_${Date.now().toString(36)}`;
      admin = new PostgreSQLAdapter();
      await admin.connect(configFor('postgres'), password);
      await admin.createDatabase(name);
      adapter = new PostgreSQLAdapter();
      await adapter.connect(configFor(name), password);
      await adapter.query('CREATE TABLE items (id int PRIMARY KEY)', [], name);
      await adapter.query('INSERT INTO items VALUES (1), (2)', [], name);
    });

    afterEach(async () => {
      await adapter.disconnect();
      await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await admin.disconnect();
    });

    it('drops it with a table open and another client connected', async () => {
      const other = new Client({ ...configFor(name), password });
      other.on('error', () => {});
      await other.connect();
      try {
        await adapter.dropDatabase(name);
      } finally {
        await other.end();
      }

      expect(await exists()).toBe(false);
      expect((await adapter.query('SELECT current_database() AS db')).rows).toEqual([
        { db: 'postgres' }
      ]);
    });

    it('drops it once a short query of its own has finished', async () => {
      const running = adapter.query('SELECT pg_sleep(1)', [], name);

      await adapter.dropDatabase(name);

      expect((await running).rows).toHaveLength(1);
      expect(await exists()).toBe(false);
    });

    it('refuses a call that arrives during the drop, instead of running it in another database', async () => {
      const dropping = adapter.dropDatabase(name);
      const late = expect(
        adapter.query('SELECT current_database() AS db', [], `${name}::public`)
      ).rejects.toThrow(/does not exist/);

      await Promise.all([dropping, late]);

      expect(await exists()).toBe(false);
    });

    it('leaves a transaction alone that begins on another database during the drop', async () => {
      const running = adapter.query('SELECT pg_sleep(1)', [], name);
      const dropping = adapter.dropDatabase(name);
      await adapter.beginTransaction('postgres');
      try {
        await Promise.all([running, dropping]);
        expect((await adapter.query('SELECT 1 AS one')).rows).toEqual([{ one: 1 }]);
      } finally {
        await adapter.rollback();
      }
      expect(await exists()).toBe(false);
    });

    it('gives up while a long query of its own is running, every time it is asked', async () => {
      const running = adapter.query('SELECT pg_sleep(14)', [], name);

      await expect(adapter.dropDatabase(name)).rejects.toThrow(STILL_RUNNING);
      await expect(adapter.dropDatabase(name)).rejects.toThrow(STILL_RUNNING);

      expect((await running).rows).toHaveLength(1);
      expect(adapter.currentDatabase).toBe(name);
      await adapter.dropDatabase(name);
      expect(await exists()).toBe(false);
    });

    it('gives up while a backup session is open, and leaves the session usable', async () => {
      const { snapshotId } = await adapter.beginReadSnapshot(name);

      await expect(adapter.dropDatabase(name)).rejects.toThrow(STILL_RUNNING);

      expect(
        (await adapter.querySnapshot(snapshotId, 'SELECT id FROM public.items')).rows
      ).toHaveLength(2);
      await adapter.endReadSnapshot(snapshotId);
      await adapter.dropDatabase(name);
      expect(await exists()).toBe(false);
    });

    it.each(['the same database', 'another database'])(
      'refuses while a transaction is open on %s, and keeps the transaction',
      async where => {
        const database = where === 'another database' ? 'postgres' : name;
        await adapter.beginTransaction(database);
        try {
          await expect(adapter.dropDatabase(name)).rejects.toThrow(/a transaction is open/);
          expect((await adapter.query('SELECT 1 AS one')).rows).toEqual([{ one: 1 }]);
        } finally {
          await adapter.rollback();
        }
        await adapter.dropDatabase(name);
        expect(await exists()).toBe(false);
      }
    );
  }
);
