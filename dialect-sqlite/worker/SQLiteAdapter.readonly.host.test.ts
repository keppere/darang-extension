import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import Database from 'better-sqlite3';
import { SQLiteAdapter } from './SQLiteAdapter';

describe('SQLiteAdapter — engine-enforced read-only execution (Phase 2b)', () => {
  let adapter: SQLiteAdapter;
  let tempDbPath: string;
  let otherDbPath: string;

  beforeEach(async () => {
    tempDbPath = path.join(
      os.tmpdir(),
      `darang-sqlite-ro-${Date.now()}-${Math.random().toString(36).slice(2)}.db`
    );
    otherDbPath = path.join(
      os.tmpdir(),
      `darang-sqlite-ro-att-${Date.now()}-${Math.random().toString(36).slice(2)}.db`
    );

    adapter = new SQLiteAdapter();
    await adapter.connect(
      {
        id: 'test-sqlite-ro',
        name: 'Test SQLite ReadOnly',
        dialect: 'sqlite',
        host: '',
        port: 0,
        user: '',
        filePath: tempDbPath,
        sqliteOptions: {
          journalMode: 'wal'
        }
      },
      ''
    );

    // Seed test table on main handle
    await adapter.query(`
      CREATE TABLE items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        val INTEGER NOT NULL
      );
      INSERT INTO items (name, val) VALUES ('alpha', 10), ('beta', 20), ('gamma', 30);
    `);
  });

  afterEach(async () => {
    await adapter.disconnect().catch(() => {});
    for (const p of [tempDbPath, otherDbPath]) {
      if (fs.existsSync(p)) {
        try {
          fs.unlinkSync(p);
        } catch {
          /* ignore */
        }
      }
    }
  });

  describe('file-backed database: dedicated read-only handle', () => {
    it('allows SELECT queries in read-only mode', async () => {
      const res = await adapter.query(
        'SELECT * FROM items ORDER BY id ASC',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { readOnly: true }
      );
      expect(res.rows).toHaveLength(3);
      expect(res.rows[0]).toMatchObject({ id: 1, name: 'alpha', val: 10 });
      expect(res.rows[2]).toMatchObject({ id: 3, name: 'gamma', val: 30 });
      expect(adapter.readOnlyDb).not.toBeNull();
    });

    it('refuses INSERT with SQLITE_READONLY', async () => {
      await expect(
        adapter.query(
          "INSERT INTO items (name, val) VALUES ('delta', 40)",
          [],
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { readOnly: true }
        )
      ).rejects.toMatchObject({
        code: 'SQLITE_READONLY',
        message: expect.stringMatching(/readonly/i)
      });
    });

    it('refuses UPDATE with SQLITE_READONLY', async () => {
      await expect(
        adapter.query(
          "UPDATE items SET val = 99 WHERE name = 'alpha'",
          [],
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { readOnly: true }
        )
      ).rejects.toMatchObject({
        code: 'SQLITE_READONLY',
        message: expect.stringMatching(/readonly/i)
      });
    });

    it('refuses DELETE with SQLITE_READONLY', async () => {
      await expect(
        adapter.query(
          "DELETE FROM items WHERE name = 'alpha'",
          [],
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { readOnly: true }
        )
      ).rejects.toMatchObject({
        code: 'SQLITE_READONLY',
        message: expect.stringMatching(/readonly/i)
      });
    });

    it('refuses CREATE TABLE with SQLITE_READONLY', async () => {
      await expect(
        adapter.query(
          'CREATE TABLE new_tbl (id INT)',
          [],
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { readOnly: true }
        )
      ).rejects.toMatchObject({
        code: 'SQLITE_READONLY',
        message: expect.stringMatching(/readonly/i)
      });
    });

    it('refuses DROP TABLE with SQLITE_READONLY', async () => {
      await expect(
        adapter.query(
          'DROP TABLE items',
          [],
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { readOnly: true }
        )
      ).rejects.toMatchObject({
        code: 'SQLITE_READONLY',
        message: expect.stringMatching(/readonly/i)
      });
    });

    it('refuses INSERT ... RETURNING with SQLITE_READONLY (stmt.reader pitfall)', async () => {
      await expect(
        adapter.query(
          "INSERT INTO items (name, val) VALUES ('omega', 99) RETURNING id",
          [],
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { readOnly: true }
        )
      ).rejects.toMatchObject({
        code: 'SQLITE_READONLY',
        message: expect.stringMatching(/readonly/i)
      });
    });

    it('refuses multi-statement DML script with SQLITE_READONLY', async () => {
      await expect(
        adapter.query(
          "SELECT 1; INSERT INTO items (name, val) VALUES ('multi', 100);",
          [],
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { readOnly: true }
        )
      ).rejects.toMatchObject({
        code: 'SQLITE_READONLY'
      });
    });
  });

  describe('attached databases', () => {
    beforeEach(async () => {
      const seedDb = new Database(otherDbPath);
      seedDb.exec(`
        CREATE TABLE other_items (id INT, label TEXT);
        INSERT INTO other_items VALUES (101, 'ext-1'), (102, 'ext-2');
      `);
      seedDb.close();

      await adapter.attachDatabase('other', otherDbPath);
    });

    it('allows reading from an attached database in read-only mode', async () => {
      const res = await adapter.query(
        'SELECT * FROM other.other_items ORDER BY id ASC',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { readOnly: true }
      );
      expect(res.rows).toHaveLength(2);
      expect(res.rows[0]).toMatchObject({ id: 101, label: 'ext-1' });
    });

    it('refuses writing to an attached database in read-only mode with SQLITE_READONLY', async () => {
      await expect(
        adapter.query(
          "INSERT INTO other.other_items VALUES (999, 'bad')",
          [],
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { readOnly: true }
        )
      ).rejects.toMatchObject({
        code: 'SQLITE_READONLY'
      });
    });

    it('throws a clear error when an attached database is in-memory (:memory:)', async () => {
      await adapter.attachDatabase('mem', ':memory:');
      await expect(
        adapter.query('SELECT 1', [], undefined, undefined, undefined, undefined, undefined, {
          readOnly: true
        })
      ).rejects.toThrow(
        /Cannot run read-only query: attached database "mem" is in-memory \(:memory:\)/i
      );
    });

    it('invalidates and re-syncs read-only handle when an attached database is detached', async () => {
      // Warm the read-only handle
      await adapter.query(
        'SELECT * FROM other.other_items',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { readOnly: true }
      );
      expect(adapter.readOnlyDb).not.toBeNull();

      // Detach 'other'
      await adapter.detachDatabase('other');
      expect(adapter.readOnlyDb).toBeNull();

      // Querying 'other' on newly opened read-only handle now fails with no such table
      await expect(
        adapter.query(
          'SELECT * FROM other.other_items',
          [],
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { readOnly: true }
        )
      ).rejects.toThrow(/no such table: other\.other_items/i);
    });
  });

  describe('loaded extensions re-application bookkeeping', () => {
    it('re-applies configured extensions to secondary read-only handle', async () => {
      // Test bookkeeping with stubbed Database.prototype.loadExtension since C loadable
      // binaries are platform-dependent and not bundled.
      const loadExtensionSpy = vi
        .spyOn(Database.prototype, 'loadExtension')
        .mockImplementation(function (this: Database.Database) {
          return this;
        });

      try {
        const extAdapter = new SQLiteAdapter();
        await extAdapter.connect(
          {
            id: 'test-sqlite-ext',
            name: 'Test SQLite Extensions',
            dialect: 'sqlite',
            host: '',
            port: 0,
            user: '',
            filePath: tempDbPath,
            sqliteAllowExtensions: true,
            sqliteExtensions: ['/dummy/extension.so', '/dummy/crypto.so']
          },
          ''
        );

        expect(extAdapter.loadedExtensions).toEqual(['/dummy/extension.so', '/dummy/crypto.so']);
        expect(loadExtensionSpy).toHaveBeenCalledWith('/dummy/extension.so');
        expect(loadExtensionSpy).toHaveBeenCalledWith('/dummy/crypto.so');

        // Clear mock calls to check read-only handle initialization
        loadExtensionSpy.mockClear();

        // Trigger lazy creation of read-only handle
        const roDb = extAdapter.getReadOnlyDb();
        expect(roDb).not.toBeNull();
        expect(loadExtensionSpy).toHaveBeenCalledWith('/dummy/extension.so');
        expect(loadExtensionSpy).toHaveBeenCalledWith('/dummy/crypto.so');

        await extAdapter.disconnect();
      } finally {
        loadExtensionSpy.mockRestore();
      }
    });
  });

  describe('concurrency: file-backed main handle writes during read-only streaming', () => {
    it('allows a write on the main handle to succeed while a read-only stream is mid-way', async () => {
      // Seed enough rows so streaming produces multiple batches
      const mainDb = adapter.requireDb();
      const insertStmt = mainDb.prepare('INSERT INTO items (name, val) VALUES (?, ?)');
      mainDb.transaction(() => {
        for (let i = 0; i < 2500; i++) {
          insertStmt.run(`gen_${i}`, i);
        }
      })();

      let writeCompletedDuringStream = false;
      let batchCount = 0;

      const roPromise = adapter.query(
        'SELECT * FROM items ORDER BY id ASC',
        [],
        undefined,
        // onRowBatch callback
        (_batch: Record<string, unknown>[]) => {
          batchCount++;
          if (batchCount === 1) {
            // Mid-stream: trigger a synchronous/concurrent write on the main handle
            const res = adapter
              .requireDb()
              .prepare("INSERT INTO items (name, val) VALUES ('concurrent_write', 777)")
              .run();
            if (res.changes === 1) {
              writeCompletedDuringStream = true;
            }
          }
        },
        undefined,
        undefined,
        undefined,
        { readOnly: true }
      );

      const result = await roPromise;
      expect(result.rowCount).toBeGreaterThanOrEqual(2500);
      expect(batchCount).toBeGreaterThan(1);
      expect(writeCompletedDuringStream).toBe(true);

      // Verify the concurrent write persisted on the main handle
      const row = adapter
        .requireDb()
        .prepare("SELECT * FROM items WHERE name = 'concurrent_write'")
        .get() as { name: string; val: number };
      expect(row).toBeDefined();
      expect(row.val).toBe(777);
    });
  });

  describe('in-memory (:memory:) database path', () => {
    let memAdapter: SQLiteAdapter;

    beforeEach(async () => {
      memAdapter = new SQLiteAdapter();
      await memAdapter.connect(
        {
          id: 'test-sqlite-mem',
          name: 'Test SQLite Memory',
          dialect: 'sqlite',
          host: '',
          port: 0,
          user: '',
          filePath: ':memory:'
        },
        ''
      );

      await memAdapter.query(`
        CREATE TABLE mem_items (id INTEGER PRIMARY KEY, title TEXT);
        INSERT INTO mem_items VALUES (1, 'one'), (2, 'two');
      `);
    });

    afterEach(async () => {
      await memAdapter.disconnect().catch(() => {});
    });

    it('executes SELECT under readOnly on :memory: handle', async () => {
      const res = await memAdapter.query(
        'SELECT * FROM mem_items ORDER BY id ASC',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { readOnly: true }
      );
      expect(res.rows).toHaveLength(2);
      expect(res.rows[0]).toMatchObject({ id: 1, title: 'one' });
    });

    it('refuses INSERT on :memory: with SQLITE_READONLY and restores query_only = OFF', async () => {
      await expect(
        memAdapter.query(
          "INSERT INTO mem_items VALUES (3, 'three')",
          [],
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { readOnly: true }
        )
      ).rejects.toMatchObject({
        code: 'SQLITE_READONLY'
      });

      // Subsequent write without readOnly must succeed (verifying PRAGMA query_only was restored)
      const res = await memAdapter.query("INSERT INTO mem_items VALUES (3, 'three')");
      expect(res.affectedRows).toBe(1);
    });

    it('refuses INSERT ... RETURNING on :memory: under readOnly', async () => {
      await expect(
        memAdapter.query(
          "INSERT INTO mem_items VALUES (4, 'four') RETURNING id",
          [],
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { readOnly: true }
        )
      ).rejects.toMatchObject({
        code: 'SQLITE_READONLY'
      });
    });

    it('proves that a concurrent write waits for the async mutex during a yielding read-only query', async () => {
      // Seed rows so streaming yields across multiple batches
      const insert = memAdapter.requireDb().prepare('INSERT INTO mem_items VALUES (?, ?)');
      memAdapter.requireDb().transaction(() => {
        for (let i = 10; i < 2010; i++) {
          insert.run(i, `item_${i}`);
        }
      })();

      const eventLog: string[] = [];
      let roBatchCount = 0;
      let writePromise: Promise<void> | null = null;

      const roPromise = memAdapter
        .query(
          'SELECT * FROM mem_items ORDER BY id ASC',
          [],
          undefined,
          // onRowBatch
          () => {
            roBatchCount++;
            eventLog.push(`ro-batch-${roBatchCount}`);
            if (roBatchCount === 1) {
              eventLog.push('launching-concurrent-write');
              // Launch concurrent write through adapter.query (must acquire mutex)
              writePromise = memAdapter
                .query("INSERT INTO mem_items VALUES (9999, 'queued')")
                .then(() => {
                  eventLog.push('write-finished');
                });
            }
          },
          undefined,
          undefined,
          undefined,
          { readOnly: true }
        )
        .then(() => {
          eventLog.push('ro-finished');
        });

      await roPromise;
      expect(writePromise).not.toBeNull();
      await writePromise;

      // The write must finish AFTER the read-only query has released the mutex and restored query_only
      expect(eventLog).toContain('ro-finished');
      expect(eventLog).toContain('write-finished');
      const roFinishedIdx = eventLog.indexOf('ro-finished');
      const writeFinishedIdx = eventLog.indexOf('write-finished');
      expect(roFinishedIdx).toBeLessThan(writeFinishedIdx);

      // Verify the write succeeded and was not refused
      const check = await memAdapter.query('SELECT * FROM mem_items WHERE id = 9999');
      expect(check.rows).toHaveLength(1);
    });
  });

  describe('handle closed on disconnect', () => {
    it('closes and nullifies readOnlyDb on disconnect', async () => {
      // Open read-only handle
      await adapter.query('SELECT 1', [], undefined, undefined, undefined, undefined, undefined, {
        readOnly: true
      });
      expect(adapter.readOnlyDb).not.toBeNull();

      await adapter.disconnect();
      expect(adapter.readOnlyDb).toBeNull();
      expect(adapter.db).toBeNull();
    });
  });
});
