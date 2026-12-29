// A tab's transaction and settings belong to that tab: nothing else may read through them, end them or inherit them.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PostgreSQLAdapter } from './PostgreSQLAdapter';
import type { ConnectionConfig } from '@shared/types/connection.types';

const testUrl = process.env.PG_TEST_URL;
const DB = 'uat615_tabs_a';
const OTHER_DB = 'uat615_tabs_b';

describe.skipIf(!testUrl)('PostgreSQL tab sessions (live)', { timeout: 30_000 }, () => {
  let adapter: PostgreSQLAdapter;
  let outside: PostgreSQLAdapter;

  const connect = async (database: string) => {
    const url = new URL(testUrl!);
    const created = new PostgreSQLAdapter();
    await created.connect(
      {
        id: 'tabs',
        name: 'tabs',
        dialect: 'postgresql',
        host: url.hostname,
        port: Number(url.port),
        user: url.username,
        database
      } as ConnectionConfig,
      decodeURIComponent(url.password)
    );
    return created;
  };
  const run = (tab: string | undefined, sql: string, database = DB, maxRows?: number) =>
    adapter.query(sql, [], database, undefined, undefined, undefined, undefined, {
      sessionKey: tab,
      maxRows
    });
  const names = async (from: PostgreSQLAdapter, tab?: string) =>
    (
      await from.query(
        'SELECT name FROM notes ORDER BY id',
        [],
        DB,
        undefined,
        undefined,
        undefined,
        undefined,
        {
          sessionKey: tab
        }
      )
    ).rows.map(r => r.name);
  const openTransactions = async () =>
    Number(
      (
        await outside.query(
          `SELECT count(*) AS n FROM pg_stat_activity WHERE datname = '${DB}' AND state LIKE 'idle in transaction%'`
        )
      ).rows[0].n
    );

  beforeAll(async () => {
    const admin = await connect('postgres');
    for (const name of [DB, OTHER_DB]) {
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.query(`CREATE DATABASE ${name}`);
    }
    await admin.disconnect();
    outside = await connect(DB);
    await outside.query('CREATE SCHEMA s2');
    await outside.query('CREATE TABLE s2.items AS SELECT 1 AS id');
    await outside.query('CREATE TABLE notes (id int PRIMARY KEY, name text)');
  });
  beforeEach(async () => {
    await outside.query('TRUNCATE notes');
    await outside.query("INSERT INTO notes VALUES (1, 'one'), (2, 'two')");
    adapter = await connect(DB);
  });
  afterEach(async () => {
    await adapter.disconnect();
  });
  afterAll(async () => {
    await outside.disconnect();
    const admin = await connect('postgres');
    for (const name of [DB, OTHER_DB]) {
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    }
    await admin.disconnect();
  });

  it('a save in another tab leaves the transaction of a tab open', async () => {
    const begun = await run('tab-1', 'BEGIN');
    expect(begun.openTransaction).toBe(true);
    await run('tab-1', "UPDATE notes SET name = 'uncommitted' WHERE id = 1");

    expect(await names(adapter, 'tab-2')).toEqual(['one', 'two']);
    expect(await names(adapter)).toEqual(['one', 'two']);
    await adapter.beginTransaction(DB);
    await adapter.query("UPDATE notes SET name = 'saved' WHERE id = 2", [], DB);
    await adapter.commit();

    expect(await names(outside)).toEqual(['one', 'saved']);
    expect(await names(adapter, 'tab-1')).toEqual(['uncommitted', 'saved']);
    const ended = await run('tab-1', 'ROLLBACK');
    expect(ended.openTransaction).toBe(false);
    expect(await names(outside)).toEqual(['one', 'saved']);
  });

  it('a statement of a tab does not join a save that is under way', async () => {
    await adapter.beginTransaction(DB);
    await adapter.query("UPDATE notes SET name = 'saving' WHERE id = 1", [], DB);
    expect(await names(adapter, 'tab-1')).toEqual(['one', 'two']);
    await adapter.rollback();
  });

  it('a limited read inside a transaction does not end it', async () => {
    await run('tab-1', 'BEGIN');
    await run('tab-1', "UPDATE notes SET name = 'uncommitted' WHERE id = 1");
    const page = await run('tab-1', 'SELECT * FROM notes ORDER BY id', DB, 1);
    expect(page.rows).toHaveLength(1);
    expect(page.openTransaction).toBe(true);
    expect(await names(outside)).toEqual(['one', 'two']);
  });

  it('a prepared statement keeps its own $1 and stays with its tab', async () => {
    await run('tab-1', 'PREPARE by_id (int) AS SELECT name FROM notes WHERE id = $1');
    expect((await run('tab-1', 'EXECUTE by_id (2)')).rows).toEqual([{ name: 'two' }]);
  });

  it('a function whose body is statements is created as typed', async () => {
    await run(
      'tab-1',
      `CREATE OR REPLACE FUNCTION rename_note(int, text) RETURNS text LANGUAGE sql BEGIN ATOMIC
         UPDATE notes SET name = CASE WHEN $2 = '' THEN name ELSE $2 END WHERE id = $1;
         SELECT name FROM notes WHERE id = $1;
       END`
    );
    expect((await run('tab-1', "SELECT rename_note(1, 'uno') AS name")).rows).toEqual([
      { name: 'uno' }
    ]);
  });

  it('a failed transaction can be rolled back by its tab', async () => {
    await run('tab-1', 'BEGIN');
    await expect(run('tab-1', 'SELECT nope')).rejects.toThrow(/nope/);
    await expect(run('tab-1', 'SELECT 1')).rejects.toThrow(/aborted/);
    expect((await run('tab-1', 'ROLLBACK')).openTransaction).toBe(false);
    expect(await names(adapter, 'tab-1')).toEqual(['one', 'two']);
  });

  it('closing the tab rolls back, and committing on close commits', async () => {
    await run('tab-1', 'BEGIN');
    await run('tab-1', "UPDATE notes SET name = 'lost' WHERE id = 1");
    await adapter.releaseSession('tab-1');
    await expect.poll(openTransactions).toBe(0);
    expect(await names(outside)).toEqual(['one', 'two']);

    await run('tab-2', 'BEGIN');
    await run('tab-2', "UPDATE notes SET name = 'kept' WHERE id = 1");
    await adapter.resolveSessionTransaction('tab-2', true);
    expect(await names(outside)).toEqual(['kept', 'two']);
  });

  it('committing a failed transaction on close says that nothing was saved', async () => {
    await run('tab-1', 'BEGIN');
    await expect(run('tab-1', 'SELECT nope')).rejects.toThrow();
    await expect(adapter.resolveSessionTransaction('tab-1', true)).rejects.toThrow(/rolled back/);
    await expect.poll(openTransactions).toBe(0);
  });

  it('keeps nothing for a tab that was closed while its statement ran', async () => {
    const running = run('tab-1', 'BEGIN; SELECT pg_sleep(0.3)');
    await expect
      .poll(async () => {
        const { rows } = await outside.query(
          "SELECT 1 FROM pg_stat_activity WHERE query LIKE 'BEGIN; SELECT pg_sleep%' AND state = 'active'"
        );
        return rows.length;
      })
      .toBe(1);
    await adapter.releaseSession('tab-1');
    await running;
    await expect.poll(openTransactions).toBe(0);
  });

  it('SET, temporary tables and advisory locks stay with their tab and reach no other', async () => {
    await run('tab-1', 'SET search_path TO s2');
    expect((await run('tab-1', 'SELECT * FROM items')).rows).toEqual([{ id: 1 }]);
    await expect(run('tab-2', 'SELECT * FROM items')).rejects.toThrow(/does not exist/);

    await run('tab-1', 'BEGIN');
    await run('tab-1', 'COMMIT');
    expect((await run('tab-1', 'SELECT * FROM items')).rows).toEqual([{ id: 1 }]);

    await run('tab-2', 'CREATE TEMP TABLE scratch AS SELECT 7 AS n');
    expect((await run('tab-2', 'SELECT n FROM scratch')).rows).toEqual([{ n: 7 }]);
    await expect(run('tab-3', 'SELECT n FROM scratch')).rejects.toThrow(/does not exist/);
  });

  it('refuses to move an open transaction to another database, and starts afresh without one', async () => {
    await run('tab-1', 'BEGIN');
    await expect(run('tab-1', 'SELECT 1', OTHER_DB)).rejects.toThrow(/open transaction/);
    await run('tab-1', 'ROLLBACK');
    await run('tab-1', 'SET search_path TO s2');
    const { rows } = await run('tab-1', 'SELECT current_database() AS db', OTHER_DB);
    expect(rows).toEqual([{ db: OTHER_DB }]);
  });

  it('says that the server ended the connection of a tab', async () => {
    await run('tab-1', 'BEGIN');
    await outside.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${DB}' AND state LIKE 'idle in transaction%'`
    );
    const errors: string[] = [];
    await expect
      .poll(() =>
        run('tab-1', 'SELECT 1 AS n').then(
          result => result.rows,
          (err: Error) => void errors.push(err.message)
        )
      )
      .toEqual([{ n: 1 }]);
    // The server's own message comes first when the statement meets it.
    expect(errors.at(-1)).toMatch(/open transaction was rolled back/);
  });

  it('leaves room for everything else however many tabs hold a transaction', async () => {
    const tabs = Array.from({ length: 12 }, (_, at) => `tab-${at}`);
    for (const tab of tabs) await run(tab, 'BEGIN');
    expect(await names(adapter)).toEqual(['one', 'two']);
    for (const tab of tabs) await adapter.releaseSession(tab);
  });

  it('a statement outside any tab never leaves a transaction for the next one', async () => {
    await run(undefined, 'BEGIN');
    await run(undefined, "UPDATE notes SET name = 'direct' WHERE id = 1");
    expect(await openTransactions()).toBe(0);
    expect(await names(outside)).toEqual(['direct', 'two']);
    await expect(run(undefined, 'BEGIN; SELECT nope')).rejects.toThrow(/nope/);
    expect(await names(adapter)).toEqual(['direct', 'two']);
  });

  it('drops a database whose tabs only hold settings, and names an open transaction', async () => {
    await run('tab-1', 'SET search_path TO public', OTHER_DB);
    await run('tab-2', 'BEGIN', OTHER_DB);
    await expect(adapter.dropDatabase(OTHER_DB)).rejects.toThrow(/open transaction/);
    await run('tab-2', 'ROLLBACK', OTHER_DB);
    const running = run('tab-1', 'SELECT pg_sleep(0.3)', OTHER_DB);
    await adapter.dropDatabase(OTHER_DB);
    await running;
    expect(await adapter.getDatabases()).not.toContain(OTHER_DB);
  });
});
