import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { SQLiteAdapter } from './SQLiteAdapter';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import type {
  FieldInfo,
  TableDefinition,
  ViewDefinition,
  TriggerDefinition
} from '@shared/types/query.types';
import type { ConnectionConfig } from '@shared/types/connection.types';

describe('SQLiteAdapter Integration Tests', () => {
  let adapter: SQLiteAdapter;
  const connectionId = 'test-sqlite';
  const tempFiles: string[] = [];

  const testConfig: ConnectionConfig = {
    id: connectionId,
    name: 'Test SQLite',
    dialect: 'sqlite',
    filePath: ':memory:',
    host: '',
    port: 0,
    user: ''
  };

  beforeAll(async () => {
    adapter = new SQLiteAdapter();
    await adapter.connect(testConfig, '');
  });

  afterAll(async () => {
    await adapter.disconnect();

    // Remove temp files
    for (const f of tempFiles) {
      if (fs.existsSync(f)) {
        try {
          fs.unlinkSync(f);
        } catch {
          // ignore: the temp file is already gone
        }
      }
    }
  });

  it('should connect and ping successfully', async () => {
    const isPingSuccess = await adapter.ping();
    expect(isPingSuccess).toBe(true);

    const version = await adapter.getVersion();
    expect(version).toContain('SQLite');
  });

  it('should return databases list (always single element matching name)', async () => {
    const databases = await adapter.getDatabases();
    expect(databases).toEqual([':memory:']);
  });

  it('should return type keywords', () => {
    const keywords = adapter.getTypeKeywords();
    expect(keywords).toContain('TEXT');
    expect(keywords).toContain('INTEGER');
  });

  it('should quote identifiers correctly', () => {
    expect(adapter.quoteIdentifier('my_table')).toBe('"my_table"');
    expect(adapter.quoteIdentifier('my"table')).toBe('"my""table"');
  });

  it('should return an empty collations list (SQLite has no server-side collation catalog)', async () => {
    expect(await adapter.getCollations()).toEqual([]);
  });

  it('should reject database lifecycle operations (SQLite is one file per connection)', async () => {
    await expect(adapter.createDatabase('other_db')).rejects.toThrow();
    await expect(adapter.dropDatabase('other_db')).rejects.toThrow();
    await expect(adapter.editDatabase(':memory:', 'renamed')).rejects.toThrow();
  });

  it('should report events as unsupported (SQLite has no native EVENT feature)', async () => {
    expect(await adapter.getEvents(':memory:')).toEqual([]);
    await expect(adapter.getEvent(':memory:', 'nonexistent')).rejects.toThrow();
    await expect(
      adapter.createEvent(':memory:', {
        name: 'x',
        body: '',
        type: 'ONE TIME',
        status: 'ENABLE'
      })
    ).rejects.toThrow();
    await expect(adapter.dropEvent(':memory:', 'nonexistent')).rejects.toThrow();
  });

  describe('Connection options (open-mode + PRAGMAs)', () => {
    const mkConfig = (
      filePath: string,
      sqliteOptions?: ConnectionConfig['sqliteOptions']
    ): ConnectionConfig => ({
      id: 'opt-test',
      name: 'opt',
      dialect: 'sqlite',
      host: '',
      port: 0,
      user: '',
      filePath,
      sqliteOptions
    });

    let optFile: string;
    beforeEach(() => {
      optFile = path.join(os.tmpdir(), `darang_opt_${Date.now()}_${Math.random()}.db`);
      tempFiles.push(optFile);
    });

    it('opens read-only and rejects writes', async () => {
      const seed = new SQLiteAdapter();
      await seed.connect(mkConfig(optFile), '');
      await seed.query(`CREATE TABLE t (id INTEGER PRIMARY KEY)`);
      await seed.query(`INSERT INTO t (id) VALUES (1)`);
      await seed.disconnect();

      const ro = new SQLiteAdapter();
      await ro.connect(mkConfig(optFile, { readOnly: true }), '');
      expect(ro.readOnly).toBe(true);
      expect((await ro.query(`SELECT COUNT(*) c FROM t`)).rows[0].c).toBe(1);
      await expect(ro.query(`INSERT INTO t (id) VALUES (2)`)).rejects.toThrow(
        /readonly|read-only/i
      );
      await ro.disconnect();
    });

    it('fileMustExist rejects a missing file', async () => {
      const a = new SQLiteAdapter();
      await expect(a.connect(mkConfig(optFile, { fileMustExist: true }), '')).rejects.toThrow();
    });

    it('applies journal_mode and can disable foreign_keys', async () => {
      const a = new SQLiteAdapter();
      await a.connect(mkConfig(optFile, { journalMode: 'wal', foreignKeys: false }), '');
      expect(
        (await a.query<{ journal_mode: string }>(`PRAGMA journal_mode`)).rows[0].journal_mode
      ).toBe('wal');
      expect(
        (await a.query<{ foreign_keys: number }>(`PRAGMA foreign_keys`)).rows[0].foreign_keys
      ).toBe(0);
      await a.disconnect();
    });

    it('defaults foreign_keys ON and busy_timeout to 5000', async () => {
      const a = new SQLiteAdapter();
      await a.connect(mkConfig(optFile), '');
      expect(
        (await a.query<{ foreign_keys: number }>(`PRAGMA foreign_keys`)).rows[0].foreign_keys
      ).toBe(1);
      expect((await a.query<{ timeout: number }>(`PRAGMA busy_timeout`)).rows[0].timeout).toBe(
        5000
      );
      await a.disconnect();
    });
  });

  describe('Schema Inspection (indexes, check constraints, primary keys)', () => {
    beforeEach(async () => {
      await adapter.createTable(':memory:', {
        name: 'inspected_items',
        columns: [
          {
            name: 'id',
            type: 'INTEGER',
            isPrimaryKey: true,
            isAutoIncrement: true,
            isUnique: false,
            nullable: false
          },
          {
            name: 'sku',
            type: 'TEXT',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          },
          {
            name: 'price',
            type: 'REAL',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          }
        ],
        indexes: [
          {
            name: 'idx_inspected_items_sku',
            columns: ['sku'],
            unique: true,
            indexType: 'BTREE',
            isPrimary: false
          }
        ],
        checks: [{ name: 'chk_price_positive', expression: 'price > 0', enforced: true }]
      });
    });

    afterEach(async () => {
      try {
        await adapter.dropTable(':memory:', 'inspected_items');
      } catch {
        /* ignore */
      }
    });

    it('should list indexes via getIndexes', async () => {
      const indexes = await adapter.getIndexes(':memory:', 'inspected_items');
      const skuIndex = indexes.find(i => i.name === 'idx_inspected_items_sku');
      expect(skuIndex).toBeDefined();
      expect(skuIndex?.unique).toBe(true);
      expect(skuIndex?.columns).toEqual(['sku']);
    });

    it('should list primary key columns via getPrimaryKeys', async () => {
      const pks = await adapter.getPrimaryKeys(':memory:', 'inspected_items');
      expect(pks).toEqual(['id']);
    });

    it('should list check constraints via getCheckConstraints', async () => {
      const checks = await adapter.getCheckConstraints(':memory:', 'inspected_items');
      const priceCheck = checks.find(c => c.expression.includes('price'));
      expect(priceCheck).toBeDefined();
      expect(priceCheck?.expression).toContain('0');
    });

    it('surfaces partial / expression / descending index details', async () => {
      await adapter.query(
        `CREATE TABLE ix (id INTEGER PRIMARY KEY, email TEXT, status TEXT, deleted_at TEXT)`
      );
      await adapter.query(
        `CREATE INDEX ix_active_email ON ix (lower(email), status DESC) WHERE deleted_at IS NULL`
      );

      const [idx] = await adapter.getIndexes(':memory:', 'ix');
      expect(idx.name).toBe('ix_active_email');
      expect(idx.columns).toEqual(['lower(email)', 'status']);
      expect(idx.expressions).toEqual([true, false]);
      expect(idx.descending).toEqual([false, true]);
      expect(idx.predicate).toBe('deleted_at IS NULL');
      expect(idx.origin).toBe('c');

      await adapter.query(`DROP TABLE ix`);
    });
  });

  describe('ATTACH DATABASE', () => {
    it('lists an attached alias and routes schema reads to it', async () => {
      const otherFile = path.join(os.tmpdir(), `darang_attach_${Date.now()}.db`);
      tempFiles.push(otherFile);
      const seed = new SQLiteAdapter();
      await seed.connect(
        { id: 'o', name: 'o', dialect: 'sqlite', host: '', port: 0, user: '', filePath: otherFile },
        ''
      );
      await seed.query(`CREATE TABLE widgets (id INTEGER PRIMARY KEY, label TEXT)`);
      await seed.query(`CREATE INDEX ix_widgets_label ON widgets (label)`);
      await seed.query(`INSERT INTO widgets (label) VALUES ('a'), ('b'), ('c')`);
      await seed.disconnect();

      await adapter.attachDatabase('lib', otherFile);
      expect(await adapter.getDatabases()).toContain('lib');

      // main and the attached alias resolve independently.
      const libTables = (await adapter.getTables('lib')).map(t => t.name);
      expect(libTables).toContain('widgets');
      expect((await adapter.getTables(':memory:')).map(t => t.name)).not.toContain('widgets');

      const cols = (await adapter.getColumns('lib', 'widgets')).map(c => c.name);
      expect(cols).toEqual(['id', 'label']);
      const idx = (await adapter.getIndexes('lib', 'widgets')).map(i => i.name);
      expect(idx).toContain('ix_widgets_label');
      expect(await adapter.getPrimaryKeys('lib', 'widgets')).toEqual(['id']);

      // Cross-database query works.
      const res = await adapter.query(`SELECT COUNT(*) c FROM lib.widgets`);
      expect(res.rows[0].c).toBe(3);

      await adapter.detachDatabase('lib');
      expect(await adapter.getDatabases()).not.toContain('lib');
    });

    it('rejects a reserved / malformed alias', async () => {
      await expect(adapter.attachDatabase('main', '/tmp/x.db')).rejects.toThrow(/reserved/i);
      await expect(adapter.attachDatabase('has space', '/tmp/x.db')).rejects.toThrow(/invalid/i);
    });
  });

  describe('virtual tables (FTS5)', () => {
    afterEach(async () => {
      await adapter.query(`DROP TABLE IF EXISTS docs`);
    });

    it('flags a virtual table with its module and hides shadow tables', async () => {
      await adapter.query(`CREATE VIRTUAL TABLE docs USING fts5(title, body)`);
      await adapter.query(`INSERT INTO docs (title, body) VALUES ('hi', 'world')`);

      const tables = await adapter.getTables(':memory:');
      const docs = tables.find(t => t.name === 'docs');
      expect(docs).toMatchObject({ isVirtual: true, virtualModule: 'fts5' });
      // FTS5 shadow tables (docs_data, docs_idx, …) are not listed by default.
      expect(tables.some(t => t.name.startsWith('docs_'))).toBe(false);
    });

    it('refuses editTable on a virtual table', async () => {
      await adapter.query(`CREATE VIRTUAL TABLE docs USING fts5(title)`);
      await expect(
        adapter.editTable(':memory:', 'docs', {
          name: 'docs',
          columns: [
            {
              name: 'title',
              type: 'TEXT',
              isPrimaryKey: false,
              isAutoIncrement: false,
              isUnique: false,
              nullable: true
            }
          ],
          indexes: []
        })
      ).rejects.toThrow(/virtual table/i);
    });
  });

  describe('backup', () => {
    it('writes a valid standalone copy of the database', async () => {
      const src = new SQLiteAdapter();
      const srcFile = path.join(os.tmpdir(), `darang_bk_src_${Date.now()}.db`);
      const dstFile = path.join(os.tmpdir(), `darang_bk_dst_${Date.now()}.db`);
      tempFiles.push(srcFile, dstFile);

      await src.connect(
        { id: 'b', name: 'b', dialect: 'sqlite', host: '', port: 0, user: '', filePath: srcFile },
        ''
      );
      await src.query(`CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)`);
      await src.query(`INSERT INTO t (v) VALUES ('a'), ('b')`);
      await src.backup(dstFile);
      await src.disconnect();

      expect(fs.existsSync(dstFile)).toBe(true);
      const copy = new SQLiteAdapter();
      await copy.connect(
        { id: 'b', name: 'b', dialect: 'sqlite', host: '', port: 0, user: '', filePath: dstFile },
        ''
      );
      expect((await copy.query(`SELECT v FROM t ORDER BY id`)).rows).toEqual([
        { v: 'a' },
        { v: 'b' }
      ]);
      await copy.disconnect();
    });

    it('rejects an in-memory source and a same-path destination', async () => {
      await expect(adapter.backup('/tmp/x.db')).rejects.toThrow(/in-memory/i);
      const f = new SQLiteAdapter();
      const file = path.join(os.tmpdir(), `darang_bk_same_${Date.now()}.db`);
      tempFiles.push(file);
      await f.connect(
        { id: 'b', name: 'b', dialect: 'sqlite', host: '', port: 0, user: '', filePath: file },
        ''
      );
      await expect(f.backup(file)).rejects.toThrow(/different/i);
      await f.disconnect();
    });
  });

  describe('showSystemObjects', () => {
    it('hides sqlite_* objects by default, shows them when opted in', async () => {
      const base = new SQLiteAdapter();
      const file = path.join(os.tmpdir(), `darang_sys_${Date.now()}.db`);
      tempFiles.push(file);

      await base.connect(
        { id: 's', name: 's', dialect: 'sqlite', host: '', port: 0, user: '', filePath: file },
        ''
      );
      // AUTOINCREMENT forces the internal sqlite_sequence table to exist.
      await base.query(`CREATE TABLE keeps (id INTEGER PRIMARY KEY AUTOINCREMENT)`);
      await base.query(`INSERT INTO keeps DEFAULT VALUES`);
      expect((await base.getTables('main')).map(t => t.name)).not.toContain('sqlite_sequence');
      await base.disconnect();

      const withSys = new SQLiteAdapter();
      await withSys.connect(
        {
          id: 's',
          name: 's',
          dialect: 'sqlite',
          host: '',
          port: 0,
          user: '',
          filePath: file,
          showSystemObjects: true
        },
        ''
      );
      expect((await withSys.getTables('main')).map(t => t.name)).toContain('sqlite_sequence');
      await withSys.disconnect();
    });
  });

  describe('getTables row-count estimates', () => {
    afterEach(async () => {
      await adapter.query(`DROP VIEW IF EXISTS rc_view`);
      await adapter.query(`DROP TABLE IF EXISTS rc_tbl`);
    });

    it('leaves rowCount undefined until ANALYZE has run', async () => {
      await adapter.query(`CREATE TABLE rc_tbl (id INTEGER PRIMARY KEY, v TEXT)`);
      await adapter.query(`INSERT INTO rc_tbl (v) VALUES ('a'), ('b'), ('c')`);

      const before = (await adapter.getTables(':memory:')).find(t => t.name === 'rc_tbl');
      expect(before?.rowCount).toBeUndefined();
    });

    it('reports the sqlite_stat1 estimate after ANALYZE, including for a multi-index table', async () => {
      await adapter.query(`CREATE TABLE rc_tbl (id INTEGER PRIMARY KEY, v TEXT, w TEXT)`);
      await adapter.query(`CREATE INDEX rc_v ON rc_tbl (v)`);
      await adapter.query(`CREATE INDEX rc_w ON rc_tbl (w)`);
      await adapter.query(
        `INSERT INTO rc_tbl (v, w) VALUES ('a','1'),('b','2'),('c','3'),('d','4'),('e','5')`
      );
      await adapter.query(`ANALYZE rc_tbl`);

      const after = (await adapter.getTables(':memory:')).find(t => t.name === 'rc_tbl');
      expect(after?.rowCount).toBe(5);
    });

    it('reports a concrete count once a table has rows (SQLite writes no stat row for an empty table)', async () => {
      await adapter.query(`CREATE TABLE rc_tbl (id INTEGER PRIMARY KEY)`);
      await adapter.query(`ANALYZE rc_tbl`);
      // Empty table → SQLite records nothing in sqlite_stat1 → estimate stays unknown.
      let after = (await adapter.getTables(':memory:')).find(t => t.name === 'rc_tbl');
      expect(after?.rowCount).toBeUndefined();

      await adapter.query(`INSERT INTO rc_tbl (id) VALUES (1)`);
      await adapter.query(`ANALYZE rc_tbl`);
      after = (await adapter.getTables(':memory:')).find(t => t.name === 'rc_tbl');
      expect(after?.rowCount).toBe(1);
    });

    it('never attaches a rowCount to a view', async () => {
      await adapter.query(`CREATE TABLE rc_tbl (id INTEGER PRIMARY KEY)`);
      await adapter.query(`INSERT INTO rc_tbl (id) VALUES (1), (2)`);
      await adapter.query(`CREATE VIEW rc_view AS SELECT * FROM rc_tbl`);
      await adapter.query(`ANALYZE rc_tbl`);

      const tables = await adapter.getTables(':memory:');
      expect(tables.find(t => t.name === 'rc_view')?.rowCount).toBeUndefined();
    });
  });

  describe('WITHOUT ROWID / STRICT table options', () => {
    afterEach(async () => {
      await adapter.query(`DROP TABLE IF EXISTS opt_tbl`);
    });

    it('creates a table with both options and reports them via getTables', async () => {
      await adapter.createTable(':memory:', {
        name: 'opt_tbl',
        columns: [
          {
            name: 'k',
            type: 'TEXT',
            isPrimaryKey: true,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          },
          {
            name: 'v',
            type: 'INTEGER',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: true
          }
        ],
        indexes: [],
        withoutRowid: true,
        strict: true
      });

      const info = (await adapter.getTables(':memory:')).find(t => t.name === 'opt_tbl');
      expect(info).toMatchObject({ withoutRowid: true, strict: true });

      const ddl = (await adapter.query(`SELECT sql FROM sqlite_master WHERE name = 'opt_tbl'`))
        .rows[0].sql as string;
      expect(ddl).toMatch(/WITHOUT ROWID/i);
      expect(ddl).toMatch(/STRICT/i);
    });

    it('leaves the flags falsy for an ordinary table', async () => {
      await adapter.createTable(':memory:', {
        name: 'opt_tbl',
        columns: [
          {
            name: 'id',
            type: 'INTEGER',
            isPrimaryKey: true,
            isAutoIncrement: true,
            isUnique: false,
            nullable: false
          }
        ],
        indexes: []
      });
      const info = (await adapter.getTables(':memory:')).find(t => t.name === 'opt_tbl');
      expect(info?.withoutRowid).toBe(false);
      expect(info?.strict).toBe(false);
    });

    it('preserves the options across editTable', async () => {
      await adapter.createTable(':memory:', {
        name: 'opt_tbl',
        columns: [
          {
            name: 'k',
            type: 'TEXT',
            isPrimaryKey: true,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          }
        ],
        indexes: [],
        strict: true,
        withoutRowid: true
      });
      await adapter.query(`INSERT INTO opt_tbl (k) VALUES ('a')`);

      await adapter.editTable(':memory:', 'opt_tbl', {
        name: 'opt_tbl',
        columns: [
          {
            name: 'k',
            originalName: 'k',
            type: 'TEXT',
            isPrimaryKey: true,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          },
          {
            name: 'note',
            type: 'TEXT',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: true
          }
        ],
        indexes: [],
        strict: true,
        withoutRowid: true
      });

      const info = (await adapter.getTables(':memory:')).find(t => t.name === 'opt_tbl');
      expect(info).toMatchObject({ withoutRowid: true, strict: true });
      const rows = (await adapter.query(`SELECT k FROM opt_tbl`)).rows;
      expect(rows).toEqual([{ k: 'a' }]);
    });
  });

  describe('partial / expression / descending indexes via createTable', () => {
    afterEach(async () => {
      await adapter.query(`DROP TABLE IF EXISTS pidx`);
    });

    it('emits WHERE + DESC + expression columns and round-trips them', async () => {
      await adapter.createTable(':memory:', {
        name: 'pidx',
        columns: [
          {
            name: 'id',
            type: 'INTEGER',
            isPrimaryKey: true,
            isAutoIncrement: true,
            isUnique: false,
            nullable: false
          },
          {
            name: 'email',
            type: 'TEXT',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: true
          },
          {
            name: 'active',
            type: 'INTEGER',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: true
          }
        ],
        indexes: [
          {
            name: 'pidx_active_email',
            columns: ['lower(email)', 'id'],
            expressions: [true, false],
            descending: [false, true],
            predicate: 'active = 1',
            unique: false,
            indexType: 'BTREE',
            isPrimary: false
          }
        ]
      });

      const [idx] = await adapter.getIndexes(':memory:', 'pidx');
      expect(idx.columns).toEqual(['lower(email)', 'id']);
      expect(idx.expressions).toEqual([true, false]);
      expect(idx.descending).toEqual([false, true]);
      expect(idx.predicate).toBe('active = 1');
    });
  });

  describe('Table and Columns CRUD', () => {
    it('should create a table, list it, get its columns, and drop it', async () => {
      const tableDef: TableDefinition = {
        name: 'test_users',
        columns: [
          {
            name: 'id',
            type: 'INTEGER',
            isPrimaryKey: true,
            isAutoIncrement: true,
            isUnique: false,
            nullable: false
          },
          {
            name: 'name',
            type: 'TEXT',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false,
            defaultValue: "'Guest'"
          },
          {
            name: 'email',
            type: 'TEXT',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: true,
            nullable: true
          }
        ],
        indexes: []
      };

      await adapter.createTable(':memory:', tableDef);

      // Get tables (should contain test_users)
      const tables = await adapter.getTables(':memory:');
      const matchedTable = tables.find(t => t.name === 'test_users');
      expect(matchedTable).toBeDefined();
      expect(matchedTable?.type).toBe('table');

      // Get columns
      const cols = await adapter.getColumns(':memory:', 'test_users');
      expect(cols.length).toBe(3);

      const idCol = cols.find(c => c.name === 'id');
      expect(idCol).toBeDefined();
      expect(idCol?.isPrimaryKey).toBe(true);
      expect(idCol?.isAutoIncrement).toBe(true);

      const nameCol = cols.find(c => c.name === 'name');
      expect(nameCol?.nullable).toBe(false);
      expect(nameCol?.defaultValue).toBe("'Guest'");

      const emailCol = cols.find(c => c.name === 'email');
      expect(emailCol?.nullable).toBe(true);

      // Drop table
      await adapter.dropTable(':memory:', 'test_users');
      const tablesAfterDrop = await adapter.getTables(':memory:');
      expect(tablesAfterDrop.find(t => t.name === 'test_users')).toBeUndefined();
    });

    it('should insert, update, and delete rows', async () => {
      const tableDef: TableDefinition = {
        name: 'todo_items',
        columns: [
          {
            name: 'id',
            type: 'INTEGER',
            isPrimaryKey: true,
            isAutoIncrement: true,
            isUnique: false,
            nullable: false
          },
          {
            name: 'task',
            type: 'TEXT',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          },
          {
            name: 'done',
            type: 'INTEGER',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false,
            defaultValue: '0'
          }
        ],
        indexes: []
      };
      await adapter.createTable(':memory:', tableDef);

      // Insert row
      const insertRes = await adapter.insertRow(':memory:', 'todo_items', {
        task: 'Write tests',
        done: 0
      });
      expect(insertRes.affectedRows).toBe(1);
      expect(insertRes.insertId).toBe(1);

      // Query row
      const selectRes = await adapter.query('SELECT * FROM todo_items');
      expect(selectRes.rows.length).toBe(1);
      expect(selectRes.rows[0]).toEqual({ id: 1, task: 'Write tests', done: 0 });

      // Update row
      const updateRes = await adapter.updateRow(':memory:', 'todo_items', { id: 1 }, { done: 1 });
      expect(updateRes.affectedRows).toBe(1);

      const selectRes2 = await adapter.query('SELECT done FROM todo_items WHERE id = 1');
      expect(selectRes2.rows[0]).toEqual({ done: 1 });

      // Delete row
      const deleteRes = await adapter.deleteRow(':memory:', 'todo_items', { id: 1 });
      expect(deleteRes.affectedRows).toBe(1);

      const selectRes3 = await adapter.query('SELECT COUNT(*) as cnt FROM todo_items');
      expect(selectRes3.rows[0]).toEqual({ cnt: 0 });
    });

    it('should reject updateRow/deleteRow with no primary key values', async () => {
      const tableDef: TableDefinition = {
        name: 'guarded_items',
        columns: [
          {
            name: 'id',
            type: 'INTEGER',
            isPrimaryKey: true,
            isAutoIncrement: true,
            isUnique: false,
            nullable: false
          },
          {
            name: 'val',
            type: 'TEXT',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          }
        ],
        indexes: []
      };
      await adapter.createTable(':memory:', tableDef);
      await adapter.insertRow(':memory:', 'guarded_items', { val: 'keep-me' });

      await expect(
        adapter.updateRow(':memory:', 'guarded_items', {}, { val: 'wiped' })
      ).rejects.toThrow();
      await expect(adapter.deleteRow(':memory:', 'guarded_items', {})).rejects.toThrow();

      const selectRes = await adapter.query('SELECT COUNT(*) as cnt FROM guarded_items');
      expect(selectRes.rows[0]).toEqual({ cnt: 1 });
    });

    it('should edit table columns using rename/recreate 4-step transaction', async () => {
      const tableDef: TableDefinition = {
        name: 'legacy_users',
        columns: [
          {
            name: 'id',
            type: 'INTEGER',
            isPrimaryKey: true,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          },
          {
            name: 'username',
            type: 'TEXT',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          },
          {
            name: 'age',
            type: 'INTEGER',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: true
          }
        ],
        indexes: []
      };
      await adapter.createTable(':memory:', tableDef);
      await adapter.insertRow(':memory:', 'legacy_users', { id: 1, username: 'alice', age: 30 });

      // Define edited table structure: drop 'age', keep 'id' and 'username'
      const editedDef: TableDefinition = {
        name: 'legacy_users',
        columns: [
          {
            name: 'id',
            type: 'INTEGER',
            isPrimaryKey: true,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          },
          {
            name: 'username',
            type: 'TEXT',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          }
        ],
        indexes: []
      };

      await adapter.editTable(':memory:', 'legacy_users', editedDef);

      // Verify columns after editing
      const cols = await adapter.getColumns(':memory:', 'legacy_users');
      expect(cols.length).toBe(2);
      expect(cols.find(c => c.name === 'age')).toBeUndefined();
      expect(cols.find(c => c.name === 'username')).toBeDefined();

      // Verify Alice still exists and has retained correct values
      const selectRes = await adapter.query('SELECT * FROM legacy_users');
      expect(selectRes.rows.length).toBe(1);
      expect(selectRes.rows[0]).toEqual({ id: 1, username: 'alice' });
    });

    it('should preserve column data when renaming a column via editTable', async () => {
      const tableDef: TableDefinition = {
        name: 'rename_col_test',
        columns: [
          {
            name: 'id',
            type: 'INTEGER',
            isPrimaryKey: true,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          },
          {
            name: 'old_name',
            type: 'TEXT',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: true
          }
        ],
        indexes: []
      };
      await adapter.createTable(':memory:', tableDef);
      await adapter.insertRow(':memory:', 'rename_col_test', { id: 1, old_name: 'value1' });

      const editedDef: TableDefinition = {
        name: 'rename_col_test',
        columns: [
          {
            name: 'id',
            type: 'INTEGER',
            isPrimaryKey: true,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          },
          {
            name: 'new_name',
            originalName: 'old_name',
            type: 'TEXT',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: true
          }
        ],
        indexes: []
      };
      await adapter.editTable(':memory:', 'rename_col_test', editedDef);

      const cols = await adapter.getColumns(':memory:', 'rename_col_test');
      expect(cols.find(c => c.name === 'old_name')).toBeUndefined();
      expect(cols.find(c => c.name === 'new_name')).toBeDefined();

      const selectRes = await adapter.query('SELECT * FROM rename_col_test');
      expect(selectRes.rows[0]).toEqual({ id: 1, new_name: 'value1' });
    });

    it('should preserve foreign keys from other tables when editing a table (no rename)', async () => {
      const parentDef: TableDefinition = {
        name: 'fk_parent',
        columns: [
          {
            name: 'id',
            type: 'INTEGER',
            isPrimaryKey: true,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          }
        ],
        indexes: []
      };
      await adapter.createTable(':memory:', parentDef);

      const childDef: TableDefinition = {
        name: 'fk_child',
        columns: [
          {
            name: 'id',
            type: 'INTEGER',
            isPrimaryKey: true,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          },
          {
            name: 'parent_id',
            type: 'INTEGER',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: true
          }
        ],
        indexes: [],
        foreignKeys: [
          {
            name: 'fk_child_parent',
            columns: ['parent_id'],
            referencedTable: 'fk_parent',
            referencedColumns: ['id'],
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE'
          }
        ]
      };
      await adapter.createTable(':memory:', childDef);

      await adapter.insertRow(':memory:', 'fk_parent', { id: 1 });
      await adapter.insertRow(':memory:', 'fk_child', { id: 1, parent_id: 1 });

      // Edit fk_parent's columns without renaming the table itself.
      const editedParentDef: TableDefinition = {
        name: 'fk_parent',
        columns: [
          {
            name: 'id',
            type: 'INTEGER',
            isPrimaryKey: true,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          },
          {
            name: 'label',
            type: 'TEXT',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: true
          }
        ],
        indexes: []
      };
      await adapter.editTable(':memory:', 'fk_parent', editedParentDef);

      // The foreign key must still resolve to the real "fk_parent" table, not an orphaned temp name.
      const fks = await adapter.getForeignKeys(':memory:', 'fk_child');
      expect(fks.find(fk => fk.referencedTable === 'fk_parent')).toBeDefined();

      // FK enforcement must still work against a nonexistent parent id.
      await expect(
        adapter.insertRow(':memory:', 'fk_child', { id: 2, parent_id: 999 })
      ).rejects.toThrow();
    });

    it('reports every column of a composite foreign key under one name', async () => {
      await adapter.query(
        'CREATE TABLE fk_comp_parent (a INTEGER NOT NULL, b INTEGER NOT NULL, PRIMARY KEY (a, b))',
        [],
        ':memory:'
      );
      await adapter.query(
        'CREATE TABLE fk_comp_child (id INTEGER PRIMARY KEY, pa INTEGER, pb INTEGER, ' +
          'FOREIGN KEY (pa, pb) REFERENCES fk_comp_parent (a, b))',
        [],
        ':memory:'
      );

      const fks = await adapter.getForeignKeys(':memory:', 'fk_comp_child');

      expect(fks.map(f => [f.column, f.referencedColumn])).toEqual([
        ['pa', 'a'],
        ['pb', 'b']
      ]);
      expect(new Set(fks.map(f => f.name)).size).toBe(1);

      // The suite shares one in-memory database.
      await adapter.query('DROP TABLE fk_comp_child', [], ':memory:');
      await adapter.query('DROP TABLE fk_comp_parent', [], ':memory:');
    });

    it('renames a table referenced by another table via foreign key and updates the reference', async () => {
      const parentDef: TableDefinition = {
        name: 'fk_parent_2',
        columns: [
          {
            name: 'id',
            type: 'INTEGER',
            isPrimaryKey: true,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          }
        ],
        indexes: []
      };
      await adapter.createTable(':memory:', parentDef);

      const childDef: TableDefinition = {
        name: 'fk_child_2',
        columns: [
          {
            name: 'id',
            type: 'INTEGER',
            isPrimaryKey: true,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          },
          {
            name: 'parent_id',
            type: 'INTEGER',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: true
          }
        ],
        indexes: [],
        foreignKeys: [
          {
            name: 'fk_child_2_parent',
            columns: ['parent_id'],
            referencedTable: 'fk_parent_2',
            referencedColumns: ['id'],
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE'
          }
        ]
      };
      await adapter.createTable(':memory:', childDef);
      await adapter.insertRow(':memory:', 'fk_parent_2', { id: 1 });
      await adapter.insertRow(':memory:', 'fk_child_2', { id: 10, parent_id: 1 });

      const renamedDef: TableDefinition = {
        ...parentDef,
        name: 'fk_parent_2_renamed'
      };

      await adapter.editTable(':memory:', 'fk_parent_2', renamedDef);

      const tables = await adapter.getTables(':memory:');
      expect(tables.find(t => t.name === 'fk_parent_2')).toBeUndefined();
      expect(tables.find(t => t.name === 'fk_parent_2_renamed')).toBeDefined();
      const childFks = await adapter.getForeignKeys(':memory:', 'fk_child_2');
      expect(childFks[0]?.referencedTable).toBe('fk_parent_2_renamed');
      expect((await adapter.query('SELECT * FROM fk_child_2')).rows).toEqual([
        { id: 10, parent_id: 1 }
      ]);
    });
  });

  describe('View Operations', () => {
    it('should create, list, retrieve, and drop views', async () => {
      const tableDef: TableDefinition = {
        name: 'employees',
        columns: [
          {
            name: 'id',
            type: 'INTEGER',
            isPrimaryKey: true,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          },
          {
            name: 'name',
            type: 'TEXT',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          },
          {
            name: 'salary',
            type: 'INTEGER',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          }
        ],
        indexes: []
      };
      await adapter.createTable(':memory:', tableDef);
      await adapter.insertRow(':memory:', 'employees', { id: 1, name: 'Bob', salary: 50000 });

      const viewDef: ViewDefinition = {
        name: 'high_earners',
        body: 'SELECT name FROM employees WHERE salary >= 40000'
      };

      await adapter.createOrReplaceView(':memory:', viewDef);

      // List views (should return view in getTables)
      const tables = await adapter.getTables(':memory:');
      const viewNode = tables.find(t => t.name === 'high_earners');
      expect(viewNode).toBeDefined();
      expect(viewNode?.type).toBe('view');

      // Get view definition
      const retrieved = await adapter.getView(':memory:', 'high_earners');
      expect(retrieved.name).toBe('high_earners');
      expect(retrieved.body).toContain('SELECT name FROM employees WHERE salary >= 40000');

      // Query view
      const queryRes = await adapter.query('SELECT * FROM high_earners');
      expect(queryRes.rows.length).toBe(1);
      expect(queryRes.rows[0]).toEqual({ name: 'Bob' });

      // Drop view
      await adapter.dropView(':memory:', 'high_earners');
      const tablesAfterDrop = await adapter.getTables(':memory:');
      expect(tablesAfterDrop.find(t => t.name === 'high_earners')).toBeUndefined();
    });
  });

  describe('Trigger Operations', () => {
    it('should create, list, retrieve, update, and drop triggers', async () => {
      const tableDef: TableDefinition = {
        name: 'log_table',
        columns: [
          {
            name: 'id',
            type: 'INTEGER',
            isPrimaryKey: true,
            isAutoIncrement: true,
            isUnique: false,
            nullable: false
          },
          {
            name: 'msg',
            type: 'TEXT',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          }
        ],
        indexes: []
      };
      await adapter.createTable(':memory:', tableDef);

      const triggerDef: TriggerDefinition = {
        name: 'after_log_insert',
        table: 'log_table',
        event: 'INSERT',
        timing: 'AFTER',
        body: `CREATE TRIGGER after_log_insert AFTER INSERT ON log_table BEGIN
          UPDATE log_table SET msg = 'hooked_' || msg WHERE id = new.id;
        END;`
      };

      await adapter.createTrigger(':memory:', triggerDef);

      // List triggers
      const triggers = await adapter.getTriggers(':memory:');
      const matched = triggers.find(t => t.name === 'after_log_insert');
      expect(matched).toBeDefined();
      expect(matched?.table).toBe('log_table');

      // Get single trigger
      const single = await adapter.getTrigger(':memory:', 'after_log_insert');
      expect(single.name).toBe('after_log_insert');
      expect(single.body).toContain('hooked_');

      // Verify trigger works on insertion
      await adapter.insertRow(':memory:', 'log_table', { msg: 'hello' });
      const queryRes = await adapter.query('SELECT msg FROM log_table');
      expect(queryRes.rows[0].msg).toBe('hooked_hello');

      // Update trigger definition
      const updatedDef: TriggerDefinition = {
        ...triggerDef,
        body: `CREATE TRIGGER after_log_insert AFTER INSERT ON log_table BEGIN
          UPDATE log_table SET msg = 'updated_hook_' || msg WHERE id = new.id;
        END;`
      };
      await adapter.updateTrigger(':memory:', 'after_log_insert', updatedDef);

      // Verify updated trigger works
      await adapter.insertRow(':memory:', 'log_table', { msg: 'world' });
      const queryRes2 = await adapter.query('SELECT msg FROM log_table WHERE id = 2');
      expect(queryRes2.rows[0].msg).toBe('updated_hook_world');

      // Drop trigger
      await adapter.dropTrigger(':memory:', 'after_log_insert');
      const triggersAfterDrop = await adapter.getTriggers(':memory:');
      expect(triggersAfterDrop.find(t => t.name === 'after_log_insert')).toBeUndefined();
    });

    it('reports timing/event from the declaration even when the body uses other DML keywords', async () => {
      await adapter.query(`CREATE TABLE orders (id INTEGER PRIMARY KEY, total REAL)`);
      await adapter.query(`CREATE TABLE audit (action TEXT, order_id INTEGER)`);
      await adapter.createTrigger(':memory:', {
        name: 'orders_audit_del',
        table: 'orders',
        event: 'DELETE',
        timing: 'AFTER',
        body: `CREATE TRIGGER orders_audit_del AFTER DELETE ON orders
          BEGIN
            INSERT INTO audit(action, order_id) VALUES ('delete', OLD.id);
          END;`
      });

      const info = (await adapter.getTriggers(':memory:')).find(t => t.name === 'orders_audit_del');
      expect(info).toMatchObject({ timing: 'AFTER', event: 'DELETE' });

      const def = await adapter.getTrigger(':memory:', 'orders_audit_del');
      expect(def).toMatchObject({ timing: 'AFTER', event: 'DELETE' });

      await adapter.query(`DROP TABLE orders`); // also drops orders_audit_del
      await adapter.query(`DROP TABLE audit`);
    });

    it('round-trips an INSTEAD OF trigger on a view', async () => {
      await adapter.query(`CREATE TABLE people (id INTEGER PRIMARY KEY, name TEXT)`);
      await adapter.query(`CREATE VIEW people_v AS SELECT id, name FROM people`);
      await adapter.createTrigger(':memory:', {
        name: 'people_v_ins',
        table: 'people_v',
        event: 'INSERT',
        timing: 'INSTEAD OF',
        body: `BEGIN
          INSERT INTO people(name) VALUES (NEW.name);
        END`
      });

      const def = await adapter.getTrigger(':memory:', 'people_v_ins');
      expect(def).toMatchObject({ timing: 'INSTEAD OF', event: 'INSERT' });

      // The INSTEAD OF trigger makes the view insertable.
      await adapter.query(`INSERT INTO people_v(id, name) VALUES (1, 'Ada')`);
      const rows = await adapter.query(`SELECT name FROM people`);
      expect(rows.rows[0].name).toBe('Ada');

      await adapter.query(`DROP TRIGGER people_v_ins`);
      await adapter.query(`DROP VIEW people_v`);
      await adapter.query(`DROP TABLE people`);
    });

    it('builds UPDATE OF and WHEN clauses from a from-scratch definition', async () => {
      await adapter.query(
        `CREATE TABLE emp (id INTEGER PRIMARY KEY, salary REAL, bumps INTEGER DEFAULT 0)`
      );
      await adapter.createTrigger(':memory:', {
        name: 'emp_raise',
        table: 'emp',
        event: 'UPDATE',
        timing: 'AFTER',
        updateOfColumns: ['salary'],
        condition: 'NEW.salary > OLD.salary',
        body: `BEGIN
          UPDATE emp SET bumps = bumps + 1 WHERE id = NEW.id;
        END`
      });

      const def = await adapter.getTrigger(':memory:', 'emp_raise');
      expect(def).toMatchObject({
        timing: 'AFTER',
        event: 'UPDATE',
        updateOfColumns: ['salary'],
        condition: 'NEW.salary > OLD.salary'
      });

      await adapter.query(`INSERT INTO emp(id, salary) VALUES (1, 100)`);
      await adapter.query(`UPDATE emp SET salary = 150 WHERE id = 1`); // fires
      await adapter.query(`UPDATE emp SET salary = 120 WHERE id = 1`); // WHEN false, no fire
      const res = await adapter.query(`SELECT bumps FROM emp WHERE id = 1`);
      expect(res.rows[0].bumps).toBe(1);

      await adapter.query(`DROP TABLE emp`); // also drops emp_raise
    });

    it('applies an editor field change when updating an existing trigger', async () => {
      await adapter.query(`CREATE TABLE ed (id INTEGER PRIMARY KEY, v TEXT)`);
      await adapter.query(`CREATE TABLE ed_log (msg TEXT)`);
      await adapter.query(
        `CREATE TRIGGER ed_trg AFTER INSERT ON ed BEGIN INSERT INTO ed_log VALUES ('fired'); END`
      );

      // Simulate the editor: load the verbatim definition, change only the Timing dropdown.
      const loaded = await adapter.getTrigger(':memory:', 'ed_trg');
      expect(loaded.timing).toBe('AFTER');
      await adapter.updateTrigger(':memory:', 'ed_trg', { ...loaded, timing: 'BEFORE' });

      const after = await adapter.getTrigger(':memory:', 'ed_trg');
      expect(after.timing).toBe('BEFORE');
      // The BEGIN…END action survived the rebuild and still fires.
      await adapter.query(`INSERT INTO ed (id, v) VALUES (1, 'x')`);
      expect((await adapter.query(`SELECT COUNT(*) c FROM ed_log`)).rows[0].c).toBe(1);

      await adapter.query(`DROP TABLE ed`);
      await adapter.query(`DROP TABLE ed_log`);
    });

    it('should preserve triggers across an editTable that does not affect them', async () => {
      const tableDef: TableDefinition = {
        name: 'trig_survive',
        columns: [
          {
            name: 'id',
            type: 'INTEGER',
            isPrimaryKey: true,
            isAutoIncrement: true,
            isUnique: false,
            nullable: false
          },
          {
            name: 'val',
            type: 'TEXT',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: true
          }
        ],
        indexes: []
      };
      await adapter.createTable(':memory:', tableDef);

      const triggerDef: TriggerDefinition = {
        name: 'trig_survive_ai',
        table: 'trig_survive',
        event: 'INSERT',
        timing: 'AFTER',
        body: `CREATE TRIGGER trig_survive_ai AFTER INSERT ON trig_survive BEGIN
          UPDATE trig_survive SET val = 'hooked_' || val WHERE id = new.id;
        END;`
      };
      await adapter.createTrigger(':memory:', triggerDef);

      // Edit the table (add a column) without touching the trigger's column.
      const editedDef: TableDefinition = {
        name: 'trig_survive',
        columns: [
          {
            name: 'id',
            type: 'INTEGER',
            isPrimaryKey: true,
            isAutoIncrement: true,
            isUnique: false,
            nullable: false
          },
          {
            name: 'val',
            type: 'TEXT',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: true
          },
          {
            name: 'extra',
            type: 'TEXT',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: true
          }
        ],
        indexes: []
      };
      await adapter.editTable(':memory:', 'trig_survive', editedDef);

      const triggers = await adapter.getTriggers(':memory:');
      expect(triggers.find(t => t.name === 'trig_survive_ai')).toBeDefined();

      await adapter.insertRow(':memory:', 'trig_survive', { val: 'hello' });
      const queryRes = await adapter.query('SELECT val FROM trig_survive');
      expect(queryRes.rows[0].val).toBe('hooked_hello');
    });

    it('renames a table that has triggers and rewrites the trigger to the new name', async () => {
      const tableDef: TableDefinition = {
        name: 'trig_fail',
        columns: [
          {
            name: 'id',
            type: 'INTEGER',
            isPrimaryKey: true,
            isAutoIncrement: true,
            isUnique: false,
            nullable: false
          },
          {
            name: 'val',
            type: 'TEXT',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: true
          }
        ],
        indexes: []
      };
      await adapter.createTable(':memory:', tableDef);

      const triggerDef: TriggerDefinition = {
        name: 'trig_fail_ai',
        table: 'trig_fail',
        event: 'INSERT',
        timing: 'AFTER',
        body: `CREATE TRIGGER trig_fail_ai AFTER INSERT ON trig_fail BEGIN
          UPDATE trig_fail SET val = 'hooked_' || val WHERE id = new.id;
        END;`
      };
      await adapter.createTrigger(':memory:', triggerDef);

      const renamedDef: TableDefinition = { ...tableDef, name: 'trig_fail_renamed' };

      await adapter.editTable(':memory:', 'trig_fail', renamedDef);

      const tables = await adapter.getTables(':memory:');
      expect(tables.find(t => t.name === 'trig_fail')).toBeUndefined();
      expect(tables.find(t => t.name === 'trig_fail_renamed')).toBeDefined();
      const triggers = await adapter.getTriggers(':memory:');
      expect(triggers.find(t => t.name === 'trig_fail_ai')?.table).toBe('trig_fail_renamed');

      await adapter.insertRow(':memory:', 'trig_fail_renamed', { val: 'hello' });
      expect((await adapter.query('SELECT val FROM trig_fail_renamed')).rows[0].val).toBe(
        'hooked_hello'
      );
    });
  });

  describe('Transactions', () => {
    it('should commit transaction successfully', async () => {
      const tableDef: TableDefinition = {
        name: 'tx_test',
        columns: [
          {
            name: 'val',
            type: 'TEXT',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          }
        ],
        indexes: []
      };
      await adapter.createTable(':memory:', tableDef);

      await adapter.beginTransaction();
      await adapter.insertRow(':memory:', 'tx_test', { val: 'A' });
      await adapter.commit();

      const selectRes = await adapter.query('SELECT * FROM tx_test');
      expect(selectRes.rows.length).toBe(1);
    });

    it('should rollback transaction successfully', async () => {
      const tableDef: TableDefinition = {
        name: 'tx_test_rollback',
        columns: [
          {
            name: 'val',
            type: 'TEXT',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          }
        ],
        indexes: []
      };
      await adapter.createTable(':memory:', tableDef);

      await adapter.beginTransaction();
      await adapter.insertRow(':memory:', 'tx_test_rollback', { val: 'A' });
      await adapter.rollback();

      const selectRes = await adapter.query('SELECT * FROM tx_test_rollback');
      expect(selectRes.rows.length).toBe(0);
    });
  });

  describe('Row streaming & cancellation', () => {
    afterEach(async () => {
      await adapter.query(`DROP TABLE IF EXISTS stream_t`);
    });

    async function seed(rows: number) {
      await adapter.query(`CREATE TABLE stream_t (id INTEGER PRIMARY KEY, v TEXT)`);
      await adapter.query(
        `WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < ${rows})
         INSERT INTO stream_t (v) SELECT 'row' || n FROM c`
      );
    }

    it('streams rows in batches via onRowBatch and returns an empty rows array', async () => {
      await seed(1300);
      const batches: number[] = [];
      const res = await adapter.query<{ v: string }>(
        `SELECT v FROM stream_t ORDER BY id`,
        [],
        ':memory:',
        rows => batches.push(rows.length)
      );

      expect(res.rows).toEqual([]); // not materialised when streaming
      expect(res.rowCount).toBe(1300);
      expect(batches.reduce((a, b) => a + b, 0)).toBe(1300);
      expect(batches.length).toBeGreaterThan(1); // 500-row batches → 3 callbacks
    });

    it('buffers rows into the result when no onRowBatch is given', async () => {
      await seed(10);
      const res = await adapter.query<{ v: string }>(`SELECT v FROM stream_t ORDER BY id`);
      expect(res.rows.map(r => r.v)).toEqual(Array.from({ length: 10 }, (_, i) => `row${i + 1}`));
    });

    it('terminate() during streaming aborts the query with the interrupt error', async () => {
      await seed(5000);
      let seen = 0;
      const run = adapter.query(`SELECT v FROM stream_t ORDER BY id`, [], ':memory:', rows => {
        seen += rows.length;
        if (seen >= 1000) void adapter.terminate();
      });
      await expect(run).rejects.toThrow(/interrupted/i);
      expect(seen).toBeLessThan(5000);
    });

    it('terminate() only affects the in-flight query, not the next one', async () => {
      await seed(20);
      await adapter.terminate(); // stray terminate before any query
      const res = await adapter.query<{ c: number }>(`SELECT COUNT(*) c FROM stream_t`);
      expect(res.rows[0].c).toBe(20);
    });

    it('cancels a recursive-CTE query of 2 000 000 rows by cancelQuery from a setImmediate', async () => {
      const sql = `
        WITH RECURSIVE cnt(x) AS (
          SELECT 1
          UNION ALL
          SELECT x + 1 FROM cnt WHERE x < 2000000
        )
        SELECT x FROM cnt;
      `;
      let batchesReceived = 0;
      const queryPromise = adapter.query(
        sql,
        [],
        ':memory:',
        () => {
          batchesReceived++;
          if (batchesReceived === 1) {
            setImmediate(() => {
              void adapter.cancelQuery('cancel-cte');
            });
          }
        },
        undefined,
        undefined,
        undefined,
        { queryId: 'cancel-cte' }
      );

      await expect(queryPromise).rejects.toMatchObject({ code: 'ECANCEL' });

      // Following query on the same adapter works
      const followUp = await adapter.query<{ val: number }>('SELECT 42 as val');
      expect(followUp.rows[0].val).toBe(42);
    });

    it('cancelQuery returns false for an unknown queryId', async () => {
      const res = await adapter.cancelQuery('nonexistent-id');
      expect(res).toBe(false);
    });

    it('the queryId is gone after completion (success, error, cancel)', async () => {
      // 1. Success path
      await adapter.query('SELECT 1', [], undefined, undefined, undefined, undefined, undefined, {
        queryId: 'succ-id'
      });
      expect(adapter.runningQueryIds.has('succ-id')).toBe(false);
      expect(adapter.cancelledQueryIds.has('succ-id')).toBe(false);
      expect(await adapter.cancelQuery('succ-id')).toBe(false);

      // 2. Error path
      await expect(
        adapter.query(
          'SELECT * FROM missing_table_err',
          [],
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { queryId: 'err-id' }
        )
      ).rejects.toThrow();
      expect(adapter.runningQueryIds.has('err-id')).toBe(false);
      expect(adapter.cancelledQueryIds.has('err-id')).toBe(false);
      expect(await adapter.cancelQuery('err-id')).toBe(false);

      // 3. Cancel path
      const sql = `
        WITH RECURSIVE cnt(x) AS (
          SELECT 1
          UNION ALL
          SELECT x + 1 FROM cnt WHERE x < 2000000
        )
        SELECT x FROM cnt;
      `;
      const qPromise = adapter.query(
        sql,
        [],
        ':memory:',
        () => {
          void adapter.cancelQuery('cancel-id');
        },
        undefined,
        undefined,
        undefined,
        { queryId: 'cancel-id' }
      );
      await expect(qPromise).rejects.toMatchObject({ code: 'ECANCEL' });
      expect(adapter.runningQueryIds.has('cancel-id')).toBe(false);
      expect(adapter.cancelledQueryIds.has('cancel-id')).toBe(false);
      expect(await adapter.cancelQuery('cancel-id')).toBe(false);
    });

    it('maxRows: 100 returns 100 rows with truncated: true and maxRows equal to the row count is not truncated', async () => {
      await seed(200);
      const capped = await adapter.query<{ v: string }>(
        'SELECT v FROM stream_t ORDER BY id',
        [],
        ':memory:',
        undefined,
        undefined,
        undefined,
        undefined,
        { maxRows: 100 }
      );
      expect(capped.rows.length).toBe(100);
      expect(capped.rowCount).toBe(100);
      expect(capped.truncated).toBe(true);

      const exact = await adapter.query<{ v: string }>(
        'SELECT v FROM stream_t ORDER BY id',
        [],
        ':memory:',
        undefined,
        undefined,
        undefined,
        undefined,
        { maxRows: 200 }
      );
      expect(exact.rows.length).toBe(200);
      expect(exact.rowCount).toBe(200);
      expect(exact.truncated).toBeUndefined();
    });

    it('maxRows stops streaming at the driver and sets truncated: true on onRowBatch', async () => {
      await seed(200);
      const streamed: { v: string }[] = [];
      const res = await adapter.query<{ v: string }>(
        'SELECT v FROM stream_t ORDER BY id',
        [],
        ':memory:',
        rows => streamed.push(...rows),
        undefined,
        undefined,
        undefined,
        { maxRows: 100 }
      );
      expect(streamed.length).toBe(100);
      expect(res.rowCount).toBe(100);
      expect(res.rows).toEqual([]);
      expect(res.truncated).toBe(true);
    });

    it('multi-statement applies the cap to the statement whose rows are delivered', async () => {
      await seed(20);
      const res = await adapter.query(
        'SELECT v FROM stream_t ORDER BY id; SELECT v FROM stream_t ORDER BY id DESC;',
        [],
        ':memory:',
        undefined,
        undefined,
        undefined,
        undefined,
        { maxRows: 5 }
      );
      // Only the last statement's rows are delivered, so the cap applies to it
      expect(res.rows.length).toBe(5);
      expect(res.truncated).toBe(true);
    });
  });

  describe('Multi-statement execution', () => {
    afterEach(async () => {
      await adapter.query(`DROP TABLE IF EXISTS ms_a`);
      await adapter.query(`DROP TABLE IF EXISTS ms_flag`);
      await adapter.query(`DROP TABLE IF EXISTS ms_b`);
    });

    it('runs every statement and returns the last one’s rows', async () => {
      const res = await adapter.query(
        `CREATE TABLE ms_a (id INTEGER PRIMARY KEY, v TEXT);
         INSERT INTO ms_a (v) VALUES ('x'), ('y');
         SELECT v FROM ms_a ORDER BY id;`
      );
      expect(res.rows).toEqual([{ v: 'x' }, { v: 'y' }]);
      expect(res.fields.map(f => f.name)).toEqual(['v']);
    });

    it('sums affectedRows across the script', async () => {
      await adapter.query(`CREATE TABLE ms_a (id INTEGER PRIMARY KEY, v TEXT)`);
      const res = await adapter.query(
        `INSERT INTO ms_a (v) VALUES ('a'), ('b');
         UPDATE ms_a SET v = 'z';`
      );
      expect(res.affectedRows).toBe(4); // 2 inserted + 2 updated
    });

    it('distributes a flat params array across statements by placeholder count', async () => {
      await adapter.query(`CREATE TABLE ms_a (id INTEGER PRIMARY KEY, v TEXT)`);
      await adapter.query(`CREATE TABLE ms_b (id INTEGER PRIMARY KEY, n INTEGER)`);
      // 1 placeholder in the first statement, 2 in the second, 1 in the trailing SELECT.
      const res = await adapter.query(
        `INSERT INTO ms_a (v) VALUES (?);
         INSERT INTO ms_b (n) VALUES (?), (?);
         SELECT v FROM ms_a WHERE v = ?;`,
        ['hello', 10, 20, 'hello']
      );
      expect(res.rows).toEqual([{ v: 'hello' }]);

      const b = await adapter.query(`SELECT n FROM ms_b ORDER BY n`);
      expect(b.rows).toEqual([{ n: 10 }, { n: 20 }]);
    });

    it('does not throw a binding-arity error when params are supplied (regression)', async () => {
      await adapter.query(`CREATE TABLE ms_a (id INTEGER PRIMARY KEY, v TEXT)`);
      await expect(
        adapter.query(`INSERT INTO ms_a (v) VALUES (?); SELECT COUNT(*) c FROM ms_a;`, ['only'])
      ).resolves.toMatchObject({ rows: [{ c: 1 }] });
    });

    it('binds a JS boolean as 0/1 (better-sqlite3 refuses to bind booleans)', async () => {
      await adapter.query(`CREATE TABLE ms_flag (id INTEGER PRIMARY KEY, flag INTEGER)`);
      await adapter.query(`INSERT INTO ms_flag (flag) VALUES (?), (?)`, [true, false]);
      const res = await adapter.query(`SELECT flag FROM ms_flag WHERE flag = ?`, [true]);
      expect(res.rows).toEqual([{ flag: 1 }]);
    });

    it('tolerates a trailing comment after the final semicolon', async () => {
      await adapter.query(`CREATE TABLE ms_a (id INTEGER PRIMARY KEY, v TEXT)`);
      await adapter.query(`INSERT INTO ms_a (v) VALUES ('x')`);

      // Single statement + trailing line comment.
      const one = await adapter.query(`SELECT v FROM ms_a; -- fetch all`);
      expect(one.rows).toEqual([{ v: 'x' }]);

      // Multi-statement script ending in a comment.
      const many = await adapter.query(
        `INSERT INTO ms_a (v) VALUES ('y');
         SELECT v FROM ms_a ORDER BY id;
         -- done`
      );
      expect(many.rows).toEqual([{ v: 'x' }, { v: 'y' }]);
    });

    it('returns an empty result for comment-only input', async () => {
      const res = await adapter.query(`-- just a note\n/* and a block */`);
      expect(res.rows).toEqual([]);
      expect(res.affectedRows).toBe(0);
    });
  });

  describe('buildEditabilityContext', () => {
    beforeEach(async () => {
      const tableDef: TableDefinition = {
        name: 'editable_users',
        columns: [
          {
            name: 'id',
            type: 'INTEGER',
            isPrimaryKey: true,
            isAutoIncrement: true,
            isUnique: false,
            nullable: false
          },
          {
            name: 'username',
            type: 'TEXT',
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false,
            nullable: false
          }
        ],
        indexes: []
      };
      await adapter.createTable(':memory:', tableDef);
    });

    afterEach(async () => {
      try {
        await adapter.dropTable(':memory:', 'editable_users');
      } catch {
        /* ignore */
      }
    });

    it('should build editability context correctly when PK is present', async () => {
      const fields = [
        {
          name: 'id',
          orgTable: 'editable_users',
          orgName: 'id',
          type: 'INTEGER',
          database: ':memory:',
          isPrimaryKey: false,
          isEditable: false,
          nullable: false
        },
        {
          name: 'username',
          orgTable: 'editable_users',
          orgName: 'username',
          type: 'TEXT',
          database: ':memory:',
          isPrimaryKey: false,
          isEditable: false,
          nullable: false
        }
      ];

      const ctx = await adapter.buildEditabilityContext(fields, ':memory:');
      expect(ctx.canEdit).toBe(true);
      expect(ctx.canInsert).toBe(true);
      expect(ctx.isJoinQuery).toBe(false);
      expect(ctx.tables['editable_users']).toEqual({
        database: 'main',
        pkColumns: ['id'],
        pkInResult: true,
        autoIncrementColumns: new Set(['id']),
        generatedColumns: new Set()
      });

      // Verify fields annotations
      expect(fields[0].isPrimaryKey).toBe(true);
      expect(fields[0].isEditable).toBe(true);
      expect(fields[1].isPrimaryKey).toBe(false);
      expect(fields[1].isEditable).toBe(true);
    });

    it('should not allow edit when PK is missing in result', async () => {
      const fields = [
        {
          name: 'username',
          orgTable: 'editable_users',
          orgName: 'username',
          type: 'TEXT',
          database: ':memory:',
          isPrimaryKey: false,
          isEditable: false,
          nullable: false
        }
      ];

      const ctx = await adapter.buildEditabilityContext(fields, ':memory:');
      expect(ctx.canEdit).toBe(false);
      expect(ctx.canInsert).toBe(false);
      expect(fields[0].isEditable).toBe(false);
    });

    it('marks VIRTUAL / STORED generated columns read-only even when the PK is present', async () => {
      await adapter.query(
        `CREATE TABLE gen_demo (
           id INTEGER PRIMARY KEY,
           qty INTEGER NOT NULL,
           price INTEGER NOT NULL,
           total_v INTEGER GENERATED ALWAYS AS (qty * price) VIRTUAL,
           total_s INTEGER GENERATED ALWAYS AS (qty * price) STORED
         )`
      );
      const mk = (orgName: string): FieldInfo => ({
        name: orgName,
        orgTable: 'gen_demo',
        orgName,
        type: 'INTEGER',
        database: ':memory:',
        isPrimaryKey: false,
        isEditable: false,
        nullable: false
      });
      const fields = [mk('id'), mk('qty'), mk('total_v'), mk('total_s')];
      const ctx = await adapter.buildEditabilityContext(fields, ':memory:');
      expect(ctx.tables['gen_demo'].generatedColumns).toEqual(new Set(['total_v', 'total_s']));
      expect(fields.find(f => f.orgName === 'qty')!.isEditable).toBe(true);
      expect(fields.find(f => f.orgName === 'total_v')!.isEditable).toBe(false);
      expect(fields.find(f => f.orgName === 'total_s')!.isEditable).toBe(false);
      expect(fields.filter(f => f.isGenerated).map(f => f.orgName)).toEqual(['total_v', 'total_s']);
      await adapter.dropTable(':memory:', 'gen_demo');
    });
  });
});
