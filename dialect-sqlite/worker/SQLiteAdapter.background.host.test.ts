import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import Database from 'better-sqlite3';
import type { SqliteOptions } from '../shared/sqliteConfig';
import { SQLiteAdapter } from './SQLiteAdapter';

async function connectSqlite(
  filePath: string,
  sqliteOptions?: SqliteOptions
): Promise<SQLiteAdapter> {
  const adapter = new SQLiteAdapter();
  await adapter.connect(
    {
      id: 'test-sqlite-bg',
      name: 'Test SQLite Background',
      dialect: 'sqlite',
      host: '',
      port: 0,
      user: '',
      filePath,
      sqliteOptions
    },
    ''
  );
  return adapter;
}

describe('SQLiteAdapter — background query isolation', () => {
  let dir: string;
  let dbPath: string;
  let otherDbPath: string;
  let adapters: SQLiteAdapter[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'darang-sqlite-bg-'));
    dbPath = join(dir, 'main.db');
    otherDbPath = join(dir, 'other.db');
    adapters = [];
  });

  afterEach(async () => {
    for (const adapter of adapters) {
      await adapter.disconnect().catch(() => undefined);
    }
    rmSync(dir, { recursive: true, force: true });
  });

  const open = async (filePath: string, sqliteOptions?: SqliteOptions) => {
    const adapter = await connectSqlite(filePath, sqliteOptions);
    adapters.push(adapter);
    return adapter;
  };

  const countRows = async (
    adapter: SQLiteAdapter,
    table: string,
    opts?: { background?: boolean; readOnly?: boolean }
  ): Promise<number> => {
    const res = await adapter.query<{ n: number }>(
      `SELECT count(*) AS n FROM ${table}`,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      opts
    );
    return Number(res.rows[0].n);
  };

  for (const journalMode of ['delete', 'wal'] as const) {
    it(`does not see uncommitted work in ${journalMode.toUpperCase()} journal mode`, async () => {
      const adapter = await open(dbPath, { journalMode });
      await adapter.query('CREATE TABLE items (id INTEGER PRIMARY KEY)');
      await adapter.query('INSERT INTO items VALUES (1)');

      await adapter.beginTransaction();
      await adapter.query('INSERT INTO items VALUES (2)');

      // Main handle sees the uncommitted row; background read sees only committed data.
      expect(await countRows(adapter, 'items')).toBe(2);
      expect(await countRows(adapter, 'items', { background: true })).toBe(1);

      await adapter.rollback();
      expect(await countRows(adapter, 'items', { background: true })).toBe(1);

      await adapter.beginTransaction();
      await adapter.query('INSERT INTO items VALUES (3)');
      await adapter.commit();
      expect(await countRows(adapter, 'items', { background: true })).toBe(2);
    });
  }

  it('uses readOnlyDb when both background and readOnly are set and refuses writes', async () => {
    const adapter = await open(dbPath, { journalMode: 'wal' });
    await adapter.query('CREATE TABLE items (id INTEGER PRIMARY KEY)');

    await adapter.beginTransaction();
    await adapter.query('INSERT INTO items VALUES (1)');

    expect(await countRows(adapter, 'items', { background: true, readOnly: true })).toBe(0);
    expect(adapter.readOnlyDb).not.toBeNull();
    expect(adapter.backgroundDb).toBeNull();

    await expect(
      adapter.query(
        'INSERT INTO items VALUES (2)',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { background: true, readOnly: true }
      )
    ).rejects.toMatchObject({ code: 'SQLITE_READONLY' });

    await adapter.rollback();
  });

  it('allows writable background queries when no transaction is open and fails fast on write lock', async () => {
    const adapter = await open(dbPath, { journalMode: 'wal', busyTimeout: 5000 });
    await adapter.query('CREATE TABLE items (id INTEGER PRIMARY KEY)');

    const res = await adapter.query(
      'INSERT INTO items VALUES (1)',
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { background: true }
    );
    expect(res.affectedRows).toBe(1);
    expect(await countRows(adapter, 'items')).toBe(1);

    await adapter.beginTransaction();
    await adapter.query('INSERT INTO items VALUES (2)');

    const startedAt = Date.now();
    await expect(
      adapter.query(
        'INSERT INTO items VALUES (3)',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { background: true }
      )
    ).rejects.toMatchObject({ code: 'SQLITE_BUSY' });
    expect(Date.now() - startedAt).toBeLessThan(2000);

    await adapter.rollback();
    expect(await countRows(adapter, 'items')).toBe(1);
  });

  it('fails fast with SQLITE_BUSY under BEGIN EXCLUSIVE in DELETE mode instead of hanging, and restores busy_timeout', async () => {
    const adapter = await open(dbPath, { journalMode: 'delete', busyTimeout: 5000 });
    await adapter.query('CREATE TABLE items (id INTEGER PRIMARY KEY)');

    // Warm the background handle before the exclusive lock so we exercise the cached-handle path too.
    await adapter.beginTransaction();
    expect(await countRows(adapter, 'items', { background: true })).toBe(0);
    await adapter.rollback();
    const bgHandle = adapter.backgroundDb!;
    expect(bgHandle.pragma('busy_timeout', { simple: true })).toBe(5000);

    await adapter.query('BEGIN EXCLUSIVE');
    await adapter.query('INSERT INTO items VALUES (1)');

    const startedAt = Date.now();
    await expect(countRows(adapter, 'items', { background: true })).rejects.toMatchObject({
      code: 'SQLITE_BUSY'
    });
    expect(Date.now() - startedAt).toBeLessThan(2000);

    await adapter.rollback();
    expect(bgHandle.pragma('busy_timeout', { simple: true })).toBe(5000);
    expect(await countRows(adapter, 'items', { background: true })).toBe(0);
  });

  it('still serves committed rows under BEGIN EXCLUSIVE in WAL mode', async () => {
    const adapter = await open(dbPath, { journalMode: 'wal', busyTimeout: 5000 });
    await adapter.query('CREATE TABLE items (id INTEGER PRIMARY KEY)');
    await adapter.query('INSERT INTO items VALUES (1)');

    await adapter.query('BEGIN EXCLUSIVE');
    await adapter.query('INSERT INTO items VALUES (2)');
    expect(await countRows(adapter, 'items', { background: true })).toBe(1);
    await adapter.rollback();
  });

  it('opens backgroundDb lazily and closes both secondary handles on disconnect', async () => {
    const adapter = await open(dbPath);
    await adapter.query('CREATE TABLE items (id INTEGER PRIMARY KEY)');

    expect(adapter.backgroundDb).toBeNull();
    expect(adapter.readOnlyDb).toBeNull();

    // With no transaction open, background queries stay on the main handle.
    expect(await countRows(adapter, 'items', { background: true })).toBe(0);
    expect(adapter.backgroundDb).toBeNull();

    await adapter.beginTransaction();
    expect(await countRows(adapter, 'items', { background: true })).toBe(0);
    await adapter.rollback();
    const bgHandle = adapter.backgroundDb!;
    expect(bgHandle).not.toBeNull();
    expect(bgHandle.open).toBe(true);

    expect(await countRows(adapter, 'items', { readOnly: true })).toBe(0);
    const roHandle = adapter.readOnlyDb!;
    expect(roHandle).not.toBeNull();
    expect(roHandle.open).toBe(true);

    await adapter.disconnect();
    expect(adapter.backgroundDb).toBeNull();
    expect(adapter.readOnlyDb).toBeNull();
    expect(bgHandle.open).toBe(false);
    expect(roHandle.open).toBe(false);
  });

  it('reuses readOnlyDb for background queries on a read-only connection', async () => {
    const seed = new Database(dbPath);
    seed.exec('CREATE TABLE items (id INTEGER PRIMARY KEY); INSERT INTO items VALUES (1);');
    seed.close();

    const adapter = await open(dbPath, { readOnly: true });
    await adapter.beginTransaction();
    expect(await countRows(adapter, 'items', { background: true })).toBe(1);
    expect(adapter.readOnlyDb).not.toBeNull();
    expect(adapter.backgroundDb).toBeNull();
    await adapter.rollback();
  });

  it('runs background queries on the main handle when no transaction is open, so TEMP tables stay visible', async () => {
    const adapter = await open(dbPath);
    await adapter.query('CREATE TEMP TABLE scratch (id INTEGER PRIMARY KEY)');
    await adapter.query('INSERT INTO scratch VALUES (1)');

    expect(await countRows(adapter, 'scratch', { background: true })).toBe(1);
    const res = await adapter.query(
      'INSERT INTO scratch VALUES (2)',
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { background: true }
    );
    expect(res.affectedRows).toBe(1);
    expect(await countRows(adapter, 'scratch')).toBe(2);
    expect(adapter.backgroundDb).toBeNull();
  });

  it('isolates attached file-backed databases and invalidates on detach', async () => {
    const seed = new Database(otherDbPath);
    seed.exec(
      'CREATE TABLE other_items (id INTEGER PRIMARY KEY); INSERT INTO other_items VALUES (1);'
    );
    seed.close();

    const adapter = await open(dbPath, { journalMode: 'wal' });
    await adapter.attachDatabase('other', otherDbPath);

    await adapter.beginTransaction();
    await adapter.query('INSERT INTO other.other_items VALUES (2)');

    expect(await countRows(adapter, 'other.other_items')).toBe(2);
    expect(await countRows(adapter, 'other.other_items', { background: true })).toBe(1);
    await adapter.rollback();

    await adapter.detachDatabase('other');
    expect(adapter.backgroundDb).toBeNull();
    await expect(countRows(adapter, 'other.other_items', { background: true })).rejects.toThrow(
      /no such table: other\.other_items/i
    );
  });

  it('rejects background queries with a clear error when an attached database is :memory:', async () => {
    const adapter = await open(dbPath);
    await adapter.attachDatabase('mem', ':memory:');

    await adapter.beginTransaction();
    await expect(
      adapter.query('SELECT 1', [], undefined, undefined, undefined, undefined, undefined, {
        background: true
      })
    ).rejects.toThrow(/Cannot run background query: attached database "mem" is in-memory/i);
    await adapter.rollback();
  });

  it('keeps background reads working on :memory: and empty-path databases via the main handle', async () => {
    for (const filePath of [':memory:', '']) {
      const adapter = await open(filePath);
      await adapter.query('CREATE TABLE items (id INTEGER PRIMARY KEY)');
      await adapter.query('INSERT INTO items VALUES (1)');

      expect(await countRows(adapter, 'items', { background: true })).toBe(1);
      expect(adapter.backgroundDb).toBeNull();
    }
  });
});
