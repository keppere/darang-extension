// A tab's transaction and settings belong to that tab: nothing else may read through them, end them or inherit them.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MySQLAdapter } from './MySQLAdapter';
import type { ConnectionConfig } from '@shared/types/connection.types';

const testUrl = process.env.MYSQL_TEST_URL;
const DB = 'uat617_tabs_a';
const OTHER_DB = 'uat617_tabs_b';

describe.skipIf(!testUrl)('MySQL tab sessions (live)', { timeout: 30_000 }, () => {
  let adapter: MySQLAdapter;
  let outside: MySQLAdapter;

  const connect = async (database?: string) => {
    const url = new URL(testUrl!);
    const created = new MySQLAdapter();
    await created.connect(
      {
        id: 'tabs',
        name: 'tabs',
        dialect: 'mysql',
        host: url.hostname,
        port: Number(url.port),
        user: url.username,
        database
      } as ConnectionConfig,
      decodeURIComponent(url.password)
    );
    return created;
  };
  const run = (
    tab: string | undefined,
    sql: string,
    options: { database?: string; maxRows?: number; queryId?: string } = {}
  ) => {
    const { database = DB, ...rest } = options;
    return adapter.query(sql, [], database, undefined, undefined, undefined, undefined, {
      sessionKey: tab,
      ...rest
    });
  };
  const names = async (from: MySQLAdapter, tab?: string) => {
    const { rows } = await from.query(
      'SELECT name FROM notes ORDER BY id',
      [],
      DB,
      undefined,
      undefined,
      undefined,
      undefined,
      { sessionKey: tab }
    );
    return rows.map(r => r.name);
  };
  const connectionIdOf = async (tab: string) =>
    Number((await run(tab, 'SELECT CONNECTION_ID() AS id')).rows[0].id);
  const isConnected = async (id: number) =>
    (await outside.query(`SELECT 1 FROM information_schema.processlist WHERE id = ${id}`)).rows
      .length > 0;

  /** Ends the connection of a tab from outside, and waits until the driver knows it. */
  const killConnectionOf = async (tab: string) => {
    const id = await connectionIdOf(tab);
    await outside.query(`KILL CONNECTION ${id}`);
    await expect.poll(() => isConnected(id)).toBe(false);
    await adapter.ping();
  };
  /** Waits until a statement that starts with `text` runs on the server. */
  const isRunning = (text: string) =>
    expect
      .poll(async () => {
        const { rows } = await outside.query(
          `SELECT 1 FROM information_schema.processlist WHERE info LIKE '${text}%'`
        );
        return rows.length;
      })
      .toBe(1);

  beforeAll(async () => {
    outside = await connect();
    for (const name of [DB, OTHER_DB]) {
      await outside.query(`DROP DATABASE IF EXISTS ${name}`);
      await outside.query(`CREATE DATABASE ${name}`);
    }
    await outside.query('CREATE TABLE notes (id int PRIMARY KEY, name text)', [], DB);
    await outside.query('CREATE TABLE ids (id int PRIMARY KEY AUTO_INCREMENT, n int)', [], DB);
  });
  beforeEach(async () => {
    await outside.query('DELETE FROM notes', [], DB);
    await outside.query("INSERT INTO notes VALUES (1, 'one'), (2, 'two')", [], DB);
    adapter = await connect(DB);
  });
  afterEach(async () => {
    await adapter.disconnect();
  });
  afterAll(async () => {
    for (const name of [DB, OTHER_DB]) await outside.query(`DROP DATABASE IF EXISTS ${name}`);
    await outside.disconnect();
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
    expect((await run('tab-1', 'ROLLBACK')).openTransaction).toBe(false);
    expect(await names(outside)).toEqual(['one', 'saved']);
  });

  it('says which database a USE moved the tab to', async () => {
    expect((await run('tab-1', `USE ${OTHER_DB}`)).sessionDatabase).toBe(OTHER_DB);
    const script = await run('tab-1', `USE ${OTHER_DB}; SELECT DATABASE() AS db`);
    expect(script).toMatchObject({ sessionDatabase: OTHER_DB, rows: [{ db: OTHER_DB }] });
    expect((await run('tab-1', 'SELECT 1')).sessionDatabase).toBeUndefined();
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
    const rows = `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1000)
      SELECT a.i, REPEAT('x', 200) AS pad FROM n a, n b`;
    for (const sql of ['SELECT * FROM notes', rows]) {
      const page = await run('tab-1', sql, { maxRows: 1 });
      expect(page.rows).toHaveLength(1);
      expect(page).toMatchObject({ truncated: true, openTransaction: true });
    }
    expect(await names(adapter, 'tab-1')).toEqual(['uncommitted', 'two']);
    expect(await names(outside)).toEqual(['one', 'two']);
  });

  it('a cancelled statement does not end the transaction it ran in', async () => {
    await run('tab-1', 'BEGIN');
    await run('tab-1', "UPDATE notes SET name = 'uncommitted' WHERE id = 1");
    const sleeping = run('tab-1', 'SELECT COUNT(*) FROM notes a, notes b WHERE SLEEP(5) = 0', {
      queryId: 'q1'
    });
    const cancelled = expect(sleeping).rejects.toMatchObject({ code: 'ECANCEL' });
    await isRunning('SELECT COUNT(*) FROM notes a');
    await adapter.cancelQuery('q1');
    await cancelled;
    expect(await names(adapter, 'tab-1')).toEqual(['uncommitted', 'two']);
    expect((await run('tab-1', 'COMMIT')).openTransaction).toBe(false);
    expect(await names(outside)).toEqual(['uncommitted', 'two']);
  });

  it('a failed statement leaves the transaction open', async () => {
    await run('tab-1', 'BEGIN');
    await run('tab-1', "UPDATE notes SET name = 'kept' WHERE id = 1");
    await expect(run('tab-1', 'SELECT nope')).rejects.toThrow(/nope/);
    await run('tab-1', 'COMMIT');
    expect(await names(outside)).toEqual(['kept', 'two']);
  });

  it('closing the tab rolls back, and committing on close commits', async () => {
    await run('tab-1', 'BEGIN');
    await run('tab-1', "UPDATE notes SET name = 'lost' WHERE id = 1");
    const connectionId = await connectionIdOf('tab-1');
    await adapter.releaseSession('tab-1');
    await expect.poll(() => isConnected(connectionId)).toBe(false);
    expect(await names(outside)).toEqual(['one', 'two']);

    await run('tab-2', 'BEGIN');
    await run('tab-2', "UPDATE notes SET name = 'kept' WHERE id = 1");
    await adapter.resolveSessionTransaction('tab-2', true);
    expect(await names(outside)).toEqual(['kept', 'two']);
    await expect(adapter.resolveSessionTransaction('tab-2', true)).rejects.toThrow(
      /Nothing was committed/
    );
  });

  it('closing the tab while its statement runs stops the statement and frees its locks', async () => {
    await run('tab-1', 'BEGIN');
    await run('tab-1', "UPDATE notes SET name = 'lost' WHERE id = 1");
    const running = expect(run('tab-1', 'SELECT SLEEP(20) AS closing')).rejects.toThrow();
    await isRunning('SELECT SLEEP(20) AS closing');
    await adapter.releaseSession('tab-1');
    await running;
    await outside.query("UPDATE notes SET name = 'free' WHERE id = 1", [], DB);
    expect(await names(outside)).toEqual(['free', 'two']);
  });

  it('tells of the transaction that autocommit = 0 opens', async () => {
    expect((await run('tab-1', 'SET autocommit = 0')).openTransaction).toBe(false);
    const updated = await run('tab-1', "UPDATE notes SET name = 'mine' WHERE id = 1");
    expect(updated.openTransaction).toBe(true);
    await adapter.query("UPDATE notes SET name = 'other' WHERE id = 2", [], DB);
    expect(await names(outside)).toEqual(['one', 'other']);
    expect((await run('tab-1', 'COMMIT')).openTransaction).toBe(false);
    expect(await names(outside)).toEqual(['mine', 'other']);
  });

  it('variables, settings and temporary tables stay with their tab and reach no other', async () => {
    await run('tab-1', 'SET @n = 7');
    await run('tab-1', "SET SESSION time_zone = '+05:00'");
    await run('tab-1', 'CREATE TEMPORARY TABLE scratch AS SELECT 7 AS n');
    expect((await run('tab-1', 'SELECT @n AS n, @@session.time_zone AS z')).rows).toEqual([
      { n: 7, z: '+05:00' }
    ]);
    expect((await run('tab-1', 'SELECT n FROM scratch')).rows).toEqual([{ n: 7 }]);
    expect((await run('tab-2', 'SELECT @n AS n')).rows).toEqual([{ n: null }]);
    await expect(run('tab-2', 'SELECT n FROM scratch')).rejects.toThrow(/doesn't exist/);
    await adapter.releaseSession('tab-1');
    const { rows } = await adapter.query('SELECT @n AS n, @@session.time_zone AS z', [], DB);
    expect(rows[0].n).toBeNull();
    expect(rows[0].z).not.toBe('+05:00');
  });

  it('LAST_INSERT_ID() is the one of the tab, and its loss is no error', async () => {
    const { insertId } = await run('tab-1', 'INSERT INTO ids (n) VALUES (1)');
    await run('tab-2', 'INSERT INTO ids (n) VALUES (2)');
    const { rows } = await run('tab-1', 'SELECT LAST_INSERT_ID() AS id');
    expect(rows).toEqual([{ id: insertId }]);
    await killConnectionOf('tab-1');
    expect((await run('tab-1', 'SELECT 1 AS n')).rows).toEqual([{ n: 1 }]);
  });

  it('a transaction may span databases', async () => {
    await run('tab-1', 'BEGIN');
    await run('tab-1', "UPDATE notes SET name = 'both' WHERE id = 1");
    const elsewhere = await run('tab-1', 'SELECT DATABASE() AS db', { database: OTHER_DB });
    expect(elsewhere).toMatchObject({ rows: [{ db: OTHER_DB }], openTransaction: true });
    await run('tab-1', 'COMMIT', { database: OTHER_DB });
    expect(await names(outside)).toEqual(['both', 'two']);
  });

  it('a trigger is created in the session of its tab, which commits as the server does', async () => {
    await run('tab-1', 'BEGIN');
    await run('tab-1', "UPDATE notes SET name = 'first' WHERE id = 1");
    const created = await run(
      'tab-1',
      'CREATE TRIGGER notes_bi BEFORE INSERT ON notes FOR EACH ROW BEGIN SET NEW.name = UPPER(NEW.name); SET @seen = 1; END'
    );
    expect(created.openTransaction).toBe(false);
    expect(await names(outside)).toEqual(['first', 'two']);
    await outside.query('DROP TRIGGER notes_bi', [], DB);
  });

  it('says that the server ended the connection of a tab', async () => {
    await run('tab-1', 'BEGIN');
    await killConnectionOf('tab-1');
    await expect(run('tab-1', 'SELECT 1 AS n')).rejects.toThrow(/open transaction was rolled back/);
    expect((await run('tab-1', 'SELECT 1 AS n')).rows).toEqual([{ n: 1 }]);
  });

  it('leaves room for everything else however many tabs hold a transaction', async () => {
    const tabs = Array.from({ length: 12 }, (_, at) => `tab-${at}`);
    for (const tab of tabs) await run(tab, 'BEGIN');
    expect(await names(adapter)).toEqual(['one', 'two']);
    for (const tab of tabs) await adapter.releaseSession(tab);
  });

  it('a statement outside any tab leaves neither a transaction nor a setting for the next one', async () => {
    await run(undefined, 'BEGIN');
    await run(undefined, "UPDATE notes SET name = 'direct' WHERE id = 1");
    expect(await names(outside)).toEqual(['direct', 'two']);
    await expect(run(undefined, 'START TRANSACTION; SELECT nope')).rejects.toThrow(/nope/);
    await run(undefined, "UPDATE notes SET name = 'after' WHERE id = 1");
    expect(await names(outside)).toEqual(['after', 'two']);
    await run(undefined, 'SET autocommit = 0');
    await run(undefined, "UPDATE notes SET name = 'again' WHERE id = 1");
    expect(await names(outside)).toEqual(['again', 'two']);
  });
});
