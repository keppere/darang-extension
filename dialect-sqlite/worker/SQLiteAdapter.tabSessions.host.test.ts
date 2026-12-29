import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, readlinkSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import Database from 'better-sqlite3';
import type { SqliteOptions } from '../shared/sqliteConfig';
import { SQLiteAdapter } from './SQLiteAdapter';

let folder: string;
let adapter: SQLiteAdapter;
const path = (name: string) => join(folder, name);

const inTab = (sessionKey: string, sql: string) =>
  adapter.query(sql, [], undefined, undefined, undefined, undefined, undefined, { sessionKey });
const tabCount = async (sessionKey: string, table = 't') =>
  (await inTab(sessionKey, `SELECT count(*) AS n FROM ${table}`)).rows[0].n;

const LONG =
  'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 90000) SELECT x FROM c';

/** How often this process has the file open. */
function openFiles(name: string): number {
  return readdirSync('/proc/self/fd').filter(fd => {
    try {
      return readlinkSync(`/proc/self/fd/${fd}`) === path(name);
    } catch {
      return false;
    }
  }).length;
}

async function connect(
  filePath: string,
  sqliteOptions: SqliteOptions = {},
  on = new SQLiteAdapter()
): Promise<void> {
  adapter = on;
  await adapter.connect(
    {
      id: 'c',
      name: 'c',
      dialect: 'sqlite',
      host: '',
      port: 0,
      user: '',
      filePath,
      sqliteOptions: { busyTimeout: 1500, ...sqliteOptions }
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

  /** A run that hands over at least once before it goes on with `then`. */
  const longRun = (sessionKey: string, then = '') => inTab(sessionKey, `${LONG}; ${then}`);
  const timeoutOf = (db: Database.Database) => db.pragma('busy_timeout', { simple: true });

  it('keeps the handle of a tab until its last run ends', async () => {
    // The first run has the handle only for what it begins later, so the second one finds nothing on it.
    const long = longRun('a', "BEGIN; INSERT INTO t VALUES (3, 'a')");
    expect(await inTab('a', 'SELECT 1')).toMatchObject({ openTransaction: false });
    await expect(inTab('a', 'DELETE FROM t')).rejects.toThrow(/busy/);
    expect(await long).toMatchObject({ openTransaction: true });
    expect(adapter.tabSessions.size).toBe(1);
    await adapter.releaseSession('a');
    expect(openFiles('own.db')).toBe(1);
    await saveInGrid(() => adapter.insertRow('own', 't', { id: 4, n: 'x' }));
    expect(committed()).toBe(2);
  });

  it('begins a transaction while another tab reads its rows', async () => {
    const long = longRun('b');
    await inTab('a', "BEGIN; INSERT INTO t VALUES (2, 'a')");
    await inTab('a', 'COMMIT');
    await long;
    expect(committed()).toBe(2);
  });

  it('gives a tab its wait back after runs that overlap', async () => {
    await inTab('a', 'PRAGMA busy_timeout = 1234');
    await inTab('b', 'BEGIN');
    const long = longRun('a');
    const second = inTab('a', 'SELECT 1');
    await Promise.all([long, second]);
    await inTab('b', 'COMMIT');
    expect((await inTab('a', 'PRAGMA busy_timeout')).rows[0].timeout).toBe(1234);
  });

  it('never waits for a tab, whatever holds the lock and whoever wants it', async () => {
    const isQuick = async (work: () => Promise<unknown>) => {
      const started = Date.now();
      await expect(work()).rejects.toThrow(/query tab.*open transaction/i);
      expect(Date.now() - started).toBeLessThan(700);
    };
    // A commit while another tab reads.
    await inTab('a', 'BEGIN; SELECT * FROM t');
    await inTab('b', "BEGIN; INSERT INTO t VALUES (2, 'b')");
    await isQuick(() => adapter.resolveSessionTransaction('b', true));
    await adapter.releaseSession('a');
    await adapter.resolveSessionTransaction('b', true);
    expect(adapter.tabSessions.size).toBe(0);

    // A save while the run that has the lock is still going.
    const long = inTab('a', `BEGIN IMMEDIATE; ${LONG}`);
    await isQuick(() => saveInGrid(() => adapter.insertRow('own', 't', { id: 3, n: 'x' })));
    await long;
    await adapter.releaseSession('a');

    // A run that started before the other tab took the lock.
    await inTab('a', 'PRAGMA foreign_keys = ON');
    const writer = longRun('a', "INSERT INTO t VALUES (4, 'a')");
    const ended = isQuick(() => writer);
    await inTab('b', 'BEGIN IMMEDIATE');
    await ended;
    await adapter.releaseSession('b');
    expect(timeoutOf(adapter.requireDb())).toBe(1500);
  });

  it('opens the handle of a tab without a wait', async () => {
    await adapter.disconnect();
    await connect(path('modes.db'), { journalMode: 'truncate' });
    await inTab('a', 'BEGIN EXCLUSIVE');
    const started = Date.now();
    await expect(inTab('b', 'BEGIN; SELECT 1')).rejects.toThrow(/open transaction/);
    expect(Date.now() - started).toBeLessThan(700);
  });

  it('closes a detached file on every handle', async () => {
    new Database(path('other.db')).exec('CREATE TABLE o (id)').close();
    const attach = `ATTACH '${path('other.db')}' AS other`;
    const readOnly = (sql: string) =>
      adapter.query(sql, [], undefined, undefined, undefined, undefined, undefined, {
        readOnly: true
      });
    await readOnly('SELECT 1');
    await inTab('a', 'PRAGMA foreign_keys = ON');
    await inTab('b', attach);
    expect((await readOnly('SELECT count(*) AS n FROM other.o')).rows[0].n).toBe(0);
    expect(await tabCount('a', 'other.o')).toBe(0);
    await adapter.detachDatabase('other');
    expect(openFiles('other.db')).toBe(0);

    await inTab('b', attach);
    await readOnly('SELECT count(*) AS n FROM other.o');
    expect(openFiles('other.db')).toBeGreaterThan(1);
    await inTab('b', 'DETACH other');
    expect(openFiles('other.db')).toBe(0);
  });

  it('does not wait for a run that only reads, and says so', async () => {
    const reading = inTab('b', LONG.replace(/FROM c$/, 'FROM c, t'));
    const started = Date.now();
    await inTab('a', "BEGIN; INSERT INTO t VALUES (2, 'a')");
    await expect(adapter.resolveSessionTransaction('a', true)).rejects.toThrow(/still reading/i);
    expect(Date.now() - started).toBeLessThan(1000);
    await reading;
    await adapter.resolveSessionTransaction('a', true);
    expect(committed()).toBe(2);
  });

  it('closes a file detached while a tab was busy, once the tab is not', async () => {
    new Database(path('other.db')).exec('CREATE TABLE o (id)').close();
    const attach = () => adapter.attachDatabase('other', path('other.db'));
    await inTab('a', 'PRAGMA foreign_keys = ON');

    await attach();
    await inTab('a', 'BEGIN');
    await adapter.detachDatabase('other');
    await adapter.resolveSessionTransaction('a', true);
    expect(openFiles('other.db')).toBe(0);

    await attach();
    await inTab('a', 'BEGIN');
    await adapter.detachDatabase('other');
    await inTab('a', 'COMMIT');
    expect(openFiles('other.db')).toBe(0);

    await attach();
    const long = longRun('a', 'SELECT 1');
    await adapter.detachDatabase('other');
    await long;
    expect(openFiles('other.db')).toBe(0);
  });

  it('closes a file on every handle that a run of no tab detached', async () => {
    new Database(path('other.db')).exec('CREATE TABLE o (id)').close();
    await adapter.query(`ATTACH '${path('other.db')}' AS other`);
    await inTab('a', 'PRAGMA foreign_keys = ON');
    expect(await tabCount('a', 'other.o')).toBe(0);
    await adapter.query('DETACH other');
    expect(openFiles('other.db')).toBe(0);
  });

  it('shows and keeps the wait that a tab set, also while another has a transaction', async () => {
    const timeout = async () => (await inTab('a', 'PRAGMA busy_timeout')).rows[0].timeout;
    await inTab('a', 'PRAGMA busy_timeout = 1234');
    await inTab('b', 'BEGIN');
    await inTab('a', 'SELECT 1');
    expect(await timeout()).toBe(1234);
    await inTab('a', 'PRAGMA busy_timeout = 0');
    await inTab('b', 'COMMIT');
    await inTab('a', 'SELECT 1');
    expect(await timeout()).toBe(0);
  });

  it('sets a journal mode while another tab reads its rows', async () => {
    const long = longRun('b');
    await inTab('a', 'PRAGMA journal_mode = PERSIST');
    await long;
    expect((await inTab('a', 'PRAGMA journal_mode')).rows[0].journal_mode).toBe('persist');
  });

  it('keeps the journal mode of an attached file in the tab, also beside a file in WAL', async () => {
    await inTab('a', 'PRAGMA journal_mode = WAL');
    await adapter.attachDatabase('other', path('other.db'));
    const modeOf = async (key: string) =>
      (await inTab(key, 'PRAGMA other.journal_mode')).rows[0].journal_mode;
    await inTab('a', 'PRAGMA other.journal_mode = MEMORY');
    expect([await modeOf('a'), await modeOf('b')]).toEqual(['memory', 'delete']);
  });

  it('ends a run with its own error when the connection closes, and closes every handle', async () => {
    await inTab('a', 'BEGIN');
    const own = expect(longRun('a')).rejects.toThrow(/interrupted/);
    const shared = expect(longRun('b')).rejects.toThrow(/interrupted/);
    await adapter.disconnect();
    await Promise.all([own, shared]);
    expect(openFiles('own.db')).toBe(0);
  });

  it('leaves no handle behind when it connects again', async () => {
    await inTab('a', "BEGIN; INSERT INTO t VALUES (2, 'a')");
    await connect(path('again.db'), {}, adapter);
    expect(openFiles('own.db')).toBe(0);
    expect(adapter.tabSessions.size).toBe(0);
  });

  it.each(['PERSIST', 'MEMORY', 'truncate'])('keeps the journal mode %s in the tab', async mode => {
    const modeOf = async (key: string) =>
      (await inTab(key, 'PRAGMA journal_mode')).rows[0].journal_mode;
    await inTab('a', `PRAGMA journal_mode = ${mode}`);
    await inTab('a', 'BEGIN; DELETE FROM t; COMMIT');
    expect([await modeOf('a'), await modeOf('b')]).toEqual([mode.toLowerCase(), 'delete']);
  });

  it('turns WAL on and off for the file', async () => {
    await inTab('a', "PRAGMA journal_mode = 'WAL'");
    expect(adapter.tabSessions.size).toBe(0);
    expect(committed('PRAGMA journal_mode')).toBe('wal');
    await inTab('b', 'SELECT * FROM t');
    await inTab('a', 'PRAGMA journal_mode = DELETE');
    expect(committed('PRAGMA journal_mode')).toBe('delete');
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

describe.each(['in memory', 'with an attached one in memory'])('tabs of a database %s', kind => {
  beforeEach(async () => {
    if (kind === 'in memory') return connect(':memory:');
    await connect(path('own.db'));
    await adapter.query("ATTACH ':memory:' AS mem");
  });

  it('lets nobody write in the transaction of a tab, or end it', async () => {
    await inTab('a', "BEGIN; INSERT INTO t VALUES (2, 'a')");
    const refused = [
      () => inTab('b', "INSERT INTO t VALUES (3, 'b')"),
      () => inTab('b', 'COMMIT'),
      () => inTab('b', 'ROLLBACK'),
      () => inTab('b', 'SAVEPOINT s'),
      () => adapter.query("INSERT INTO t VALUES (3, 'x')"),
      () => adapter.insertRow('main', 't', { id: 3 }),
      () => adapter.updateRow('main', 't', { id: 1 }, { n: 'x' }),
      () => adapter.deleteRow('main', 't', { id: 1 }),
      () => adapter.createOrReplaceView('main', { name: 'v', body: 'SELECT 1' }),
      () => adapter.dropView('main', 'v'),
      () => adapter.dropTrigger('main', 'tr'),
      () => adapter.dropTable('main', 't')
    ];
    for (const work of refused) await expect(work()).rejects.toThrow(/open transaction/i);
    await adapter.rollback();
    expect(await tabCount('b')).toBe(2);
    expect(await inTab('a', 'COMMIT')).toMatchObject({ openTransaction: false });
    await inTab('b', "INSERT INTO t VALUES (3, 'b')");
    expect(await tabCount('a')).toBe(3);
  });

  it('keeps a tab out of a save of the grid', async () => {
    await adapter.beginTransaction();
    await expect(inTab('a', "INSERT INTO t VALUES (3, 'a')")).rejects.toThrow(/being saved/);
    await expect(inTab('a', 'ROLLBACK')).rejects.toThrow(/being saved/);
    await adapter.insertRow('main', 't', { id: 2, n: 'grid' });
    await adapter.commit();
    expect(await tabCount('a')).toBe(2);
  });

  it('rolls back a tab that closes while its rows are read', async () => {
    await inTab('a', "BEGIN; INSERT INTO t VALUES (2, 'a')");
    const ended = expect(inTab('a', LONG)).rejects.toThrow(/interrupted/);
    await new Promise(resolve => setImmediate(resolve));
    await adapter.releaseSession('a');
    await ended;
    expect(await tabCount('b')).toBe(1);
    await inTab('b', "INSERT INTO t VALUES (3, 'b')");
  });

  it('rolls back a tab of the new connection while a run of the old one still ends', async () => {
    const ended = expect(inTab('a', LONG)).rejects.toThrow(/interrupted/);
    await new Promise(resolve => setImmediate(resolve));
    await adapter.disconnect();
    await connect(':memory:', {}, adapter);
    await inTab('a', "BEGIN; INSERT INTO t VALUES (2, 'a')");
    await adapter.releaseSession('a');
    await ended;
    expect(await tabCount('b')).toBe(1);
  });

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
