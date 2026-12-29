import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import Database from 'better-sqlite3';
import { SQLiteAdapter } from './SQLiteAdapter';

let folder: string;
let adapter: SQLiteAdapter;
const path = (name: string) => join(folder, name);

const inTab = (sessionKey: string, sql: string) =>
  adapter.query(sql, [], undefined, undefined, undefined, undefined, undefined, { sessionKey });
const tabCount = async (sessionKey: string, table = 't') =>
  (await inTab(sessionKey, `SELECT count(*) AS n FROM ${table}`)).rows[0].n;

async function connect(filePath: string): Promise<void> {
  adapter = new SQLiteAdapter();
  await adapter.connect(
    {
      id: 'c',
      name: 'c',
      dialect: 'sqlite',
      host: '',
      port: 0,
      user: '',
      filePath,
      sqliteOptions: { busyTimeout: 1500 }
    },
    ''
  );
  await adapter.query(
    'CREATE TABLE t (id INTEGER PRIMARY KEY, n TEXT); INSERT INTO t VALUES (1, 1)'
  );
}

/** What another program reads, which is only what is committed. */
function committed(sql = 'SELECT count(*) FROM t'): unknown {
  const other = new Database(path('own.db'), { readonly: true });
  try {
    return other.prepare(sql).pluck().get();
  } finally {
    other.close();
  }
}

async function saveInGrid(sql: () => Promise<unknown>): Promise<void> {
  await adapter.beginTransaction('own');
  try {
    await sql();
    await adapter.commit();
  } catch (err) {
    await adapter.rollback();
    throw err;
  }
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'darang-sqlite-tabs-'));
});

afterEach(async () => {
  await adapter.disconnect();
  rmSync(folder, { recursive: true, force: true });
});

describe('tabs of a database file', () => {
  beforeEach(() => connect(path('own.db')));

  it('keeps the transaction of a tab apart from the other tabs and the grid', async () => {
    expect(await inTab('a', 'BEGIN')).toMatchObject({ openTransaction: true });
    expect(await tabCount('b')).toBe(1);
    await inTab('b', "INSERT INTO t VALUES (2, 'b')");
    await saveInGrid(() => adapter.insertRow('own', 't', { id: 3, n: 'grid' }));
    expect(committed()).toBe(3);

    await inTab('a', "INSERT INTO t VALUES (4, 'a')");
    expect(await tabCount('a')).toBe(4);
    expect(await tabCount('b')).toBe(3);
    expect(await inTab('a', 'ROLLBACK')).toMatchObject({ openTransaction: false });
    expect(committed()).toBe(3);
  });

  it('does not hold up the others at a lock of a tab, and says who has it', async () => {
    await inTab('a', "BEGIN; INSERT INTO t VALUES (2, 'a')");
    const started = Date.now();
    await expect(
      saveInGrid(() => adapter.updateRow('own', 't', { id: 1 }, { n: 'grid' }))
    ).rejects.toThrow(/query tab.*open transaction/i);
    await expect(inTab('b', 'DELETE FROM t')).rejects.toThrow(/query tab.*open transaction/i);
    await expect(
      adapter.createOrReplaceView('own', { name: 'v', body: 'SELECT 1' })
    ).rejects.toThrow(/query tab.*open transaction/i);
    expect(Date.now() - started).toBeLessThan(1000);

    await inTab('a', 'COMMIT');
    await saveInGrid(() => adapter.updateRow('own', 't', { id: 1 }, { n: 'grid' }));
    expect(committed('SELECT n FROM t WHERE id = 1')).toBe('grid');
    expect(adapter.requireDb().pragma('busy_timeout', { simple: true })).toBe(1500);
  });

  it.each([true, false])(
    'ends the transaction as the close guard was told, commit %s',
    async commit => {
      await inTab('a', "BEGIN; INSERT INTO t VALUES (2, 'a')");
      await adapter.resolveSessionTransaction('a', commit);
      await adapter.releaseSession('a');
      expect(committed()).toBe(commit ? 2 : 1);
      await saveInGrid(() => adapter.deleteRow('own', 't', { id: 1 }));
    }
  );

  it('rolls back what a closed tab left open', async () => {
    await inTab('a', "SAVEPOINT s; INSERT INTO t VALUES (2, 'a')");
    await adapter.releaseSession('a');
    expect(committed()).toBe(1);
    await saveInGrid(() => adapter.insertRow('own', 't', { id: 3, n: 'x' }));
  });

  it('closes a tab while its rows are still read', async () => {
    await inTab('a', 'BEGIN');
    const run = adapter.query(
      'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 50000) SELECT x FROM c',
      [],
      undefined,
      () => undefined,
      undefined,
      undefined,
      undefined,
      { sessionKey: 'a', queryId: 'q' }
    );
    const ended = expect(run).rejects.toThrow(/interrupted/);
    await adapter.releaseSession('a');
    await ended;
    await saveInGrid(() => adapter.insertRow('own', 't', { id: 3, n: 'x' }));
    expect(committed()).toBe(2);
  });

  it('keeps a setting and a temporary table in the tab that made them', async () => {
    await inTab('a', 'PRAGMA foreign_keys = OFF');
    await inTab('a', 'CREATE TEMP TABLE scratch (id INTEGER PRIMARY KEY)');
    const foreignKeys = async (key: string) =>
      (await inTab(key, 'PRAGMA foreign_keys')).rows[0].foreign_keys;
    expect([await foreignKeys('a'), await foreignKeys('b')]).toEqual([0, 1]);
    expect(await tabCount('a', 'scratch')).toBe(0);
    await expect(tabCount('b', 'scratch')).rejects.toThrow(/no such table/);

    const { fields } = await inTab('a', 'SELECT * FROM scratch');
    const context = await adapter.buildEditabilityContext(fields, 'own');
    expect(context.canEdit).toBe(false);
    expect(context.tables.scratch.readOnlyReason).toMatch(/temporary/i);
  });

  it('does not count a read of a setting as one', async () => {
    await inTab('a', 'PRAGMA table_info(t); PRAGMA main.foreign_keys; PRAGMA user_version = 7');
    expect(adapter.tabSessions.size).toBe(0);
    expect(committed('PRAGMA user_version')).toBe(7);
  });

  it('has the same attached files in every tab', async () => {
    new Database(path('other.db')).exec('CREATE TABLE o (id)').close();
    await inTab('a', 'BEGIN');
    await inTab('b', `ATTACH '${path('other.db')}' AS other`);
    expect(await tabCount('a', 'other.o')).toBe(0);
    await inTab('a', 'COMMIT');
    await inTab('a', 'PRAGMA cache_size = 100');
    await inTab('a', `DETACH other; ATTACH '${path('other.db')}' AS again`);
    expect(await tabCount('b', 'again.o')).toBe(0);
    await expect(tabCount('b', 'other.o')).rejects.toThrow(/no such table/);
    expect(await adapter.getDatabases()).toEqual(['own', 'again']);
  });

  it('leaves a run in a tab out of a save of the grid', async () => {
    await adapter.beginTransaction('own');
    expect(await inTab('a', "INSERT INTO t VALUES (2, 'a')")).toMatchObject({
      openTransaction: false
    });
    await adapter.rollback();
    expect(committed()).toBe(2);
    expect(adapter.tabSessions.size).toBe(0);
  });
});

describe('tabs of a database in memory', () => {
  beforeEach(() => connect(':memory:'));

  it('refuses a save of the grid while a tab has a transaction', async () => {
    expect(await inTab('a', "BEGIN; INSERT INTO t VALUES (2, 'a')")).toMatchObject({
      openTransaction: true
    });
    expect(await inTab('b', 'SELECT 1')).toMatchObject({ openTransaction: false });
    await expect(adapter.beginTransaction()).rejects.toThrow(/query tab.*open transaction/i);
    await adapter.resolveSessionTransaction('a', true);
    expect(await tabCount('b')).toBe(2);
    await adapter.beginTransaction();
    await adapter.commit();
  });

  it('rolls back only the transaction of the tab that closes', async () => {
    await inTab('a', "BEGIN; INSERT INTO t VALUES (2, 'a')");
    await adapter.releaseSession('b');
    expect(await tabCount('a')).toBe(2);
    await adapter.releaseSession('a');
    expect(await tabCount('b')).toBe(1);
  });
});
