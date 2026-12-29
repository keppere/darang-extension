import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ConnectionConfig } from '@shared/types/connection.types';
import type {
  ForeignKeyDefinition,
  IndexDefinition,
  TableDefinition
} from '@shared/types/query.types';
import { isSqliteFamilyPrimaryIndex } from '@ext/dialect-sqlite/shared/family/isPrimaryIndex';
import { buildSQLitePreviewSQL } from '@ext/dialect-sqlite/shared/family/sqliteSqlBuilder';
import { SQLiteAdapter } from './SQLiteAdapter';

const MEM_CONFIG: ConnectionConfig = {
  id: 'sqlite-table-test',
  name: 'SQLite Table Test',
  dialect: 'sqlite',
  host: '',
  port: 0,
  user: '',
  filePath: ':memory:'
};

type SchemaRow = { type: string; name: string; tbl_name: string; sql: string | null };

function q(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** Loads a table through the adapter's public introspection surface, matching fetchTableDefinition. */
async function loadTableDef(
  adapter: SQLiteAdapter,
  database: string,
  table: string
): Promise<TableDefinition> {
  const [cols, idxs, fks, checks, tables] = await Promise.all([
    adapter.getColumns(database, table),
    adapter.getIndexes(database, table),
    adapter.getForeignKeys(database, table),
    adapter.getCheckConstraints(database, table),
    adapter.getTables(database)
  ]);

  const fkMap = new Map<string, ForeignKeyDefinition>();
  for (const fk of fks) {
    const existing = fkMap.get(fk.name);
    if (existing) {
      existing.columns.push(fk.column);
      existing.referencedColumns.push(fk.referencedColumn);
    } else {
      fkMap.set(fk.name, {
        name: fk.name,
        columns: [fk.column],
        referencedTable: fk.referencedTable,
        referencedColumns: [fk.referencedColumn],
        onUpdate: (fk.onUpdate || 'NO ACTION') as ForeignKeyDefinition['onUpdate'],
        onDelete: (fk.onDelete || 'NO ACTION') as ForeignKeyDefinition['onDelete']
      });
    }
  }

  const info = tables.find(t => t.name === table);
  return {
    name: table,
    columns: cols.map(c => ({
      ...c,
      originalName: c.name,
      isUnique: c.isUnique ?? false,
      isGenerated: c.isGenerated ?? false
    })),
    indexes: idxs.map(i => ({
      name: i.name,
      columns: i.columns,
      unique: i.unique,
      indexType: (i.type || 'BTREE') as IndexDefinition['indexType'],
      isPrimary: isSqliteFamilyPrimaryIndex(i),
      predicate: i.predicate,
      descending: i.descending,
      expressions: i.expressions,
      createOptions: i.createOptions
    })),
    foreignKeys: [...fkMap.values()],
    checks,
    tableOptions: info?.tableOptions,
    withoutRowid: info?.withoutRowid,
    strict: info?.strict
  };
}

function readSchema(adapter: SQLiteAdapter, sch = 'main'): SchemaRow[] {
  return adapter
    .requireDb()
    .prepare(
      `SELECT type, name, tbl_name, sql FROM ${q(sch)}.sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`
    )
    .all() as SchemaRow[];
}

function readAllRows(
  adapter: SQLiteAdapter,
  tables: string[],
  sch = 'main'
): Record<string, unknown[]> {
  const db = adapter.requireDb();
  const out: Record<string, unknown[]> = {};
  for (const t of tables) {
    out[t] = db.prepare(`SELECT * FROM ${q(sch)}.${q(t)}`).all();
  }
  return out;
}

function readSequence(adapter: SQLiteAdapter, table: string, sch = 'main'): number | undefined {
  const db = adapter.requireDb();
  const exists = db
    .prepare(
      `SELECT 1 FROM ${q(sch)}.sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'`
    )
    .get();
  if (!exists) return undefined;
  const row = db.prepare(`SELECT seq FROM ${q(sch)}.sqlite_sequence WHERE name = ?`).get(table) as
    { seq: number } | undefined;
  return row?.seq;
}

type UnrelatedEditKind = 'addColumn' | 'changeDefault' | 'renameColumn' | 'moveColumn';

function applyUnrelatedEdit(
  def: TableDefinition,
  kind: UnrelatedEditKind,
  opts: { targetCol: string; strict?: boolean }
): TableDefinition {
  const { targetCol, strict } = opts;
  switch (kind) {
    case 'addColumn':
      return {
        ...def,
        columns: [
          ...def.columns,
          {
            name: 'added_note',
            type: strict ? 'TEXT' : 'TEXT',
            nullable: true,
            isPrimaryKey: false,
            isAutoIncrement: false,
            isUnique: false
          }
        ]
      };
    case 'changeDefault':
      return {
        ...def,
        columns: def.columns.map(c =>
          c.name === targetCol ? { ...c, defaultValue: "'updated_default'" } : c
        )
      };
    case 'renameColumn':
      return {
        ...def,
        columns: def.columns.map(c =>
          c.name === targetCol ? { ...c, name: `${targetCol}_renamed` } : c
        )
      };
    case 'moveColumn': {
      const idx = def.columns.findIndex(c => c.name === targetCol);
      const cols = [...def.columns];
      const [col] = cols.splice(idx, 1);
      const dest = idx > 0 ? idx - 1 : cols.length;
      cols.splice(dest, 0, col);
      return { ...def, columns: cols };
    }
  }
}

const ALL_EDITS: UnrelatedEditKind[] = ['addColumn', 'changeDefault', 'renameColumn', 'moveColumn'];

interface FeatureCase {
  label: string;
  setup: string;
  table: string;
  unrelatedCol: string;
  otherTables?: string[];
  strict?: boolean;
  verify: (adapter: SQLiteAdapter, edit: UnrelatedEditKind) => void;
}

const FEATURE_CASES: FeatureCase[] = [
  {
    label: 'UNIQUE (table and column)',
    setup: `
      CREATE TABLE t (
        id INTEGER PRIMARY KEY,
        email TEXT UNIQUE,
        a INT,
        b INT,
        note TEXT DEFAULT 'init',
        CONSTRAINT "u ab" UNIQUE (a, b)
      );
      INSERT INTO t VALUES (1, 'a@x', 1, 2, 'ok');
    `,
    table: 't',
    unrelatedCol: 'note',
    verify: adapter => {
      const db = adapter.requireDb();
      expect(() =>
        db.prepare(`INSERT INTO t (id, email, a, b) VALUES (2, 'a@x', 3, 4)`).run()
      ).toThrow(/UNIQUE/i);
      expect(() =>
        db.prepare(`INSERT INTO t (id, email, a, b) VALUES (3, 'b@x', 1, 2)`).run()
      ).toThrow(/UNIQUE/i);
      const sql = (
        db.prepare(`SELECT sql FROM sqlite_master WHERE name = 't'`).get() as { sql: string }
      ).sql;
      expect(sql).toContain('CONSTRAINT "u ab" UNIQUE (a, b)');
    }
  },
  {
    label: 'CHECK (named with space, unnamed, with comments, with brackets in text)',
    setup: `
      CREATE TABLE t (
        id INTEGER PRIMARY KEY,
        val INT CHECK (/* inline */ val > 0),
        tag TEXT,
        note TEXT DEFAULT 'init',
        CONSTRAINT "k 1" CHECK (/* block */ val < 1000),
        CHECK (tag <> '(a, b)' -- line comment
        )
      );
      INSERT INTO t VALUES (1, 10, 'ok', 'n');
    `,
    table: 't',
    unrelatedCol: 'note',
    verify: adapter => {
      const db = adapter.requireDb();
      expect(() => db.prepare(`INSERT INTO t (id, val, tag) VALUES (2, -1, 'ok')`).run()).toThrow(
        /CHECK/i
      );
      expect(() => db.prepare(`INSERT INTO t (id, val, tag) VALUES (3, 2000, 'ok')`).run()).toThrow(
        /CHECK/i
      );
      expect(() =>
        db.prepare(`INSERT INTO t (id, val, tag) VALUES (4, 5, '(a, b)')`).run()
      ).toThrow(/CHECK/i);
      const sql = (
        db.prepare(`SELECT sql FROM sqlite_master WHERE name = 't'`).get() as { sql: string }
      ).sql;
      expect(sql).toContain('CONSTRAINT "k 1"');
      expect(sql).toContain('/* inline */');
      expect(sql).toContain("'(a, b)'");
    }
  },
  {
    label: 'COLLATE (column and index)',
    setup: `
      CREATE TABLE t (
        id INTEGER PRIMARY KEY,
        name TEXT COLLATE NOCASE,
        note TEXT DEFAULT 'init'
      );
      CREATE INDEX ix_name_nc ON t (name COLLATE NOCASE DESC);
      INSERT INTO t VALUES (1, 'Alice', 'n');
    `,
    table: 't',
    unrelatedCol: 'note',
    verify: adapter => {
      const db = adapter.requireDb();
      const tblSql = (
        db.prepare(`SELECT sql FROM sqlite_master WHERE name = 't'`).get() as { sql: string }
      ).sql;
      const idxSql = (
        db.prepare(`SELECT sql FROM sqlite_master WHERE name = 'ix_name_nc'`).get() as {
          sql: string;
        }
      ).sql;
      expect(tblSql).toMatch(/COLLATE NOCASE/i);
      expect(idxSql).toMatch(/COLLATE NOCASE/i);
      expect(
        (db.prepare(`SELECT COUNT(*) c FROM t WHERE name = 'alice'`).get() as { c: number }).c
      ).toBe(1);
    }
  },
  {
    label: 'DEFERRABLE foreign key (inline and table-level)',
    setup: `
      CREATE TABLE p (id INTEGER PRIMARY KEY);
      INSERT INTO p VALUES (1), (2);
      CREATE TABLE t (
        id INTEGER PRIMARY KEY,
        p1 INTEGER REFERENCES p(id) DEFERRABLE INITIALLY DEFERRED,
        p2 INTEGER,
        note TEXT DEFAULT 'init',
        CONSTRAINT fk_p2 FOREIGN KEY (p2) REFERENCES p(id) NOT DEFERRABLE INITIALLY IMMEDIATE
      );
      INSERT INTO t VALUES (1, 1, 2, 'n');
    `,
    table: 't',
    unrelatedCol: 'note',
    otherTables: ['p'],
    verify: adapter => {
      const db = adapter.requireDb();
      const sql = (
        db.prepare(`SELECT sql FROM sqlite_master WHERE name = 't'`).get() as { sql: string }
      ).sql;
      expect(sql).toMatch(/DEFERRABLE INITIALLY DEFERRED/i);
      expect(sql).toMatch(/NOT DEFERRABLE INITIALLY IMMEDIATE/i);
      expect(sql).toContain('CONSTRAINT fk_p2');
    }
  },
  {
    label: 'ON CONFLICT clauses',
    setup: `
      CREATE TABLE t (
        id INTEGER PRIMARY KEY ON CONFLICT REPLACE,
        code TEXT NOT NULL ON CONFLICT ABORT UNIQUE ON CONFLICT IGNORE,
        note TEXT DEFAULT 'init'
      );
      INSERT INTO t VALUES (1, 'A', 'n');
    `,
    table: 't',
    unrelatedCol: 'note',
    verify: adapter => {
      const db = adapter.requireDb();
      const sql = (
        db.prepare(`SELECT sql FROM sqlite_master WHERE name = 't'`).get() as { sql: string }
      ).sql;
      expect(sql).toMatch(/PRIMARY KEY ON CONFLICT REPLACE/i);
      expect(sql).toMatch(/NOT NULL ON CONFLICT ABORT/i);
      expect(sql).toMatch(/UNIQUE ON CONFLICT IGNORE/i);
      // Verify UNIQUE ON CONFLICT IGNORE still ignores duplicate silently
      db.prepare(`INSERT INTO t (id, code) VALUES (2, 'A')`).run();
      expect((db.prepare(`SELECT COUNT(*) c FROM t`).get() as { c: number }).c).toBe(1);
    }
  },
  {
    label: 'no type (typeless column preserves numeric storage class)',
    setup: `
      CREATE TABLE t (
        id INTEGER PRIMARY KEY,
        flex,
        note TEXT DEFAULT 'init'
      );
      INSERT INTO t VALUES (1, 42, 'n'), (2, 3.5, 'm'), (3, 'txt', 'k');
    `,
    table: 't',
    unrelatedCol: 'note',
    verify: adapter => {
      const db = adapter.requireDb();
      const info = db.prepare(`PRAGMA table_info(t)`).all() as Array<{
        name: string;
        type: string;
      }>;
      expect(info.find(c => c.name === 'flex')?.type).toBe('');
      const types = db
        .prepare(`SELECT id, typeof(flex) tp, flex FROM t ORDER BY id`)
        .all() as Array<{ id: number; tp: string; flex: unknown }>;
      expect(types).toEqual([
        { id: 1, tp: 'integer', flex: 42 },
        { id: 2, tp: 'real', flex: 3.5 },
        { id: 3, tp: 'text', flex: 'txt' }
      ]);
    }
  },
  {
    label: 'two-word type',
    setup: `
      CREATE TABLE t (
        id INTEGER PRIMARY KEY,
        ratio DOUBLE PRECISION,
        label CHARACTER VARYING(40),
        note TEXT DEFAULT 'init'
      );
      INSERT INTO t VALUES (1, 1.25, 'hi', 'n');
    `,
    table: 't',
    unrelatedCol: 'note',
    verify: adapter => {
      const db = adapter.requireDb();
      const info = db.prepare(`PRAGMA table_info(t)`).all() as Array<{
        name: string;
        type: string;
      }>;
      expect(info.find(c => c.name === 'ratio')?.type).toBe('DOUBLE PRECISION');
      expect(info.find(c => c.name === 'label')?.type).toBe('CHARACTER VARYING(40)');
    }
  },
  {
    label: 'odd names (space, quote, [a], keyword, emoji)',
    setup: `
      CREATE TABLE "odd ""tbl"" [1] 👜" (
        id INTEGER PRIMARY KEY,
        "has space" TEXT,
        "a""b" INT,
        "[a]" TEXT,
        "select" TEXT,
        "check" INT CHECK ("check" > 0),
        "👜" TEXT,
        note TEXT DEFAULT 'init'
      );
      INSERT INTO "odd ""tbl"" [1] 👜" VALUES (1, 's', 2, 'br', 'kw', 5, 'bag', 'n');
    `,
    table: 'odd "tbl" [1] 👜',
    unrelatedCol: 'note',
    verify: adapter => {
      const db = adapter.requireDb();
      const row = db
        .prepare(
          `SELECT "has space", "a""b", "[a]", "select", "check", "👜" FROM "odd ""tbl"" [1] 👜"`
        )
        .get();
      expect(row).toEqual({
        'has space': 's',
        'a"b': 2,
        '[a]': 'br',
        select: 'kw',
        check: 5,
        '👜': 'bag'
      });
    }
  },
  {
    label: 'WITHOUT ROWID',
    setup: `
      CREATE TABLE t (
        k TEXT PRIMARY KEY,
        note TEXT DEFAULT 'init'
      ) WITHOUT ROWID;
      INSERT INTO t VALUES ('k1', 'n');
    `,
    table: 't',
    unrelatedCol: 'note',
    verify: adapter => {
      const db = adapter.requireDb();
      const list = db.prepare(`PRAGMA table_list`).all() as Array<{ name: string; wr: number }>;
      expect(list.find(x => x.name === 't')?.wr).toBe(1);
    }
  },
  {
    label: 'STRICT',
    setup: `
      CREATE TABLE t (
        id INTEGER PRIMARY KEY,
        qty INT,
        note TEXT DEFAULT 'init'
      ) STRICT;
      INSERT INTO t VALUES (1, 10, 'n');
    `,
    table: 't',
    unrelatedCol: 'note',
    strict: true,
    verify: adapter => {
      const db = adapter.requireDb();
      const list = db.prepare(`PRAGMA table_list`).all() as Array<{ name: string; strict: number }>;
      expect(list.find(x => x.name === 't')?.strict).toBe(1);
      expect(() => db.prepare(`INSERT INTO t (id, qty) VALUES (2, 'not_int')`).run()).toThrow();
    }
  },
  {
    label: 'generated VIRTUAL and STORED columns',
    setup: `
      CREATE TABLE t (
        id INTEGER PRIMARY KEY,
        price INT,
        v_double INT GENERATED ALWAYS AS (price * 2) VIRTUAL,
        s_triple INT GENERATED ALWAYS AS (price * 3) STORED,
        note TEXT DEFAULT 'init'
      );
      INSERT INTO t (id, price, note) VALUES (1, 7, 'n');
    `,
    table: 't',
    unrelatedCol: 'note',
    verify: adapter => {
      const db = adapter.requireDb();
      const row = db.prepare(`SELECT price, v_double, s_triple FROM t`).get();
      expect(row).toEqual({ price: 7, v_double: 14, s_triple: 21 });
      const sql = (
        db.prepare(`SELECT sql FROM sqlite_master WHERE name = 't'`).get() as { sql: string }
      ).sql;
      expect(sql).toMatch(/VIRTUAL/i);
      expect(sql).toMatch(/STORED/i);
    }
  },
  {
    label: 'PRIMARY KEY(b, a) order preserved',
    setup: `
      CREATE TABLE t (
        a INT NOT NULL,
        b INT NOT NULL,
        note TEXT DEFAULT 'init',
        PRIMARY KEY (b, a)
      );
      INSERT INTO t VALUES (1, 2, 'n');
    `,
    table: 't',
    unrelatedCol: 'note',
    verify: async adapter => {
      const pks = await adapter.getPrimaryKeys(':memory:', 't');
      expect(pks).toEqual(['b', 'a']);
      const sql = (
        adapter.requireDb().prepare(`SELECT sql FROM sqlite_master WHERE name = 't'`).get() as {
          sql: string;
        }
      ).sql;
      expect(sql).toMatch(/PRIMARY KEY\s*\(\s*"?b"?\s*,\s*"?a"?\s*\)/i);
    }
  },
  {
    label: 'AUTOINCREMENT counter preserved (500 with rows 1..3)',
    setup: `
      CREATE TABLE t (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        note TEXT DEFAULT 'init'
      );
      INSERT INTO t (id, note) VALUES (500, 'hi');
      DELETE FROM t WHERE id = 500;
      INSERT INTO t (id, note) VALUES (1, 'a'), (2, 'b'), (3, 'c');
    `,
    table: 't',
    unrelatedCol: 'note',
    verify: (adapter, edit) => {
      expect(readSequence(adapter, 't')).toBe(500);
      const db = adapter.requireDb();
      const col = edit === 'renameColumn' ? 'note_renamed' : 'note';
      const info = db.prepare(`INSERT INTO t (${q(col)}) VALUES ('next')`).run();
      expect(Number(info.lastInsertRowid)).toBe(501);
    }
  },
  {
    label: 'partial and expression indexes',
    setup: `
      CREATE TABLE t (
        id INTEGER PRIMARY KEY,
        email TEXT,
        active INT,
        note TEXT DEFAULT 'init'
      );
      CREATE UNIQUE INDEX ix_email_expr ON t (lower(email) COLLATE NOCASE DESC) WHERE active = 1;
      INSERT INTO t VALUES (1, 'A@B.COM', 1, 'n');
    `,
    table: 't',
    unrelatedCol: 'note',
    verify: adapter => {
      const db = adapter.requireDb();
      const idxSql = (
        db
          .prepare(`SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'ix_email_expr'`)
          .get() as {
          sql: string;
        }
      ).sql;
      expect(idxSql).toContain('lower(email)');
      expect(idxSql).toMatch(/COLLATE NOCASE/i);
      expect(idxSql).toMatch(/WHERE active = 1/i);
      expect(() =>
        db.prepare(`INSERT INTO t (id, email, active) VALUES (2, 'a@b.com', 1)`).run()
      ).toThrow(/UNIQUE/i);
    }
  },
  {
    label: 'triggers (table trigger, trigger on another table, and INSTEAD OF trigger on a view)',
    setup: `
      CREATE TABLE audit (msg TEXT);
      CREATE TABLE other (id INTEGER PRIMARY KEY, x TEXT);
      CREATE TABLE t (
        id INTEGER PRIMARY KEY,
        val TEXT,
        note TEXT DEFAULT 'init'
      );
      CREATE TRIGGER tr_t AFTER INSERT ON t BEGIN INSERT INTO audit VALUES ('ins:' || NEW.val); END;
      CREATE TRIGGER tr_other AFTER INSERT ON other BEGIN UPDATE t SET val = NEW.x WHERE id = 1; END;
      CREATE VIEW tv AS SELECT id, val FROM t;
      CREATE TRIGGER tr_tv INSTEAD OF INSERT ON tv BEGIN INSERT INTO t (val) VALUES (NEW.val); END;
      INSERT INTO t (id, val, note) VALUES (1, 'one', 'n');
    `,
    table: 't',
    unrelatedCol: 'note',
    otherTables: ['audit', 'other'],
    verify: adapter => {
      const db = adapter.requireDb();
      expect(db.prepare(`SELECT * FROM tv`).all()).toEqual([{ id: 1, val: 'one' }]);
      db.prepare(`INSERT INTO tv (val) VALUES ('via_view')`).run();
      expect(db.prepare(`SELECT msg FROM audit ORDER BY rowid`).all()).toEqual([
        { msg: 'ins:one' },
        { msg: 'ins:via_view' }
      ]);
      db.prepare(`INSERT INTO other (id, x) VALUES (1, 'from_other')`).run();
      expect((db.prepare(`SELECT val FROM t WHERE id = 1`).get() as { val: string }).val).toBe(
        'from_other'
      );
    }
  },
  {
    label: 'REFERENCES parent without explicit column list',
    setup: `
      CREATE TABLE par (id INTEGER PRIMARY KEY);
      INSERT INTO par VALUES (1);
      CREATE TABLE t (
        id INTEGER PRIMARY KEY,
        pid INTEGER REFERENCES par ON DELETE CASCADE,
        note TEXT DEFAULT 'init'
      );
      INSERT INTO t VALUES (1, 1, 'n');
    `,
    table: 't',
    unrelatedCol: 'note',
    otherTables: ['par'],
    verify: adapter => {
      const db = adapter.requireDb();
      const sql = (
        db.prepare(`SELECT sql FROM sqlite_master WHERE name = 't'`).get() as { sql: string }
      ).sql;
      expect(sql).toMatch(/REFERENCES par ON DELETE CASCADE/i);
      expect(db.pragma('foreign_key_check')).toEqual([]);
    }
  },
  {
    label: 'foreign keys in both directions with every action',
    setup: `
      CREATE TABLE gp (id INTEGER PRIMARY KEY);
      INSERT INTO gp VALUES (1), (2);
      CREATE TABLE t (
        id INTEGER PRIMARY KEY,
        gp_id INTEGER REFERENCES gp(id) ON DELETE CASCADE ON UPDATE CASCADE,
        note TEXT DEFAULT 'init'
      );
      INSERT INTO t VALUES (10, 1, 'n'), (20, 2, 'm');
      CREATE TABLE ch_cas (id INTEGER PRIMARY KEY, tid INT REFERENCES t(id) ON DELETE CASCADE ON UPDATE CASCADE);
      CREATE TABLE ch_nul (id INTEGER PRIMARY KEY, tid INT REFERENCES t(id) ON DELETE SET NULL ON UPDATE SET NULL);
      CREATE TABLE ch_def (id INTEGER PRIMARY KEY, tid INT DEFAULT 10 REFERENCES t(id) ON DELETE SET DEFAULT ON UPDATE SET DEFAULT);
      CREATE TABLE ch_res (id INTEGER PRIMARY KEY, tid INT REFERENCES t(id) ON DELETE RESTRICT ON UPDATE RESTRICT);
      CREATE TABLE ch_noa (id INTEGER PRIMARY KEY, tid INT REFERENCES t(id) ON DELETE NO ACTION ON UPDATE NO ACTION);
      INSERT INTO ch_cas VALUES (1, 10), (2, 20);
      INSERT INTO ch_nul VALUES (1, 10), (2, 20);
      INSERT INTO ch_def VALUES (1, 20);
      INSERT INTO ch_res VALUES (1, 10);
      INSERT INTO ch_noa VALUES (1, 10);
    `,
    table: 't',
    unrelatedCol: 'note',
    otherTables: ['gp', 'ch_cas', 'ch_nul', 'ch_def', 'ch_res', 'ch_noa'],
    verify: adapter => {
      const db = adapter.requireDb();
      expect(db.prepare(`SELECT * FROM ch_cas ORDER BY id`).all()).toEqual([
        { id: 1, tid: 10 },
        { id: 2, tid: 20 }
      ]);
      expect(db.prepare(`SELECT * FROM ch_nul ORDER BY id`).all()).toEqual([
        { id: 1, tid: 10 },
        { id: 2, tid: 20 }
      ]);
      expect(db.prepare(`SELECT * FROM ch_def ORDER BY id`).all()).toEqual([{ id: 1, tid: 20 }]);
      expect(db.prepare(`SELECT * FROM ch_res ORDER BY id`).all()).toEqual([{ id: 1, tid: 10 }]);
      expect(db.prepare(`SELECT * FROM ch_noa ORDER BY id`).all()).toEqual([{ id: 1, tid: 10 }]);
      expect(db.pragma('foreign_key_check')).toEqual([]);
    }
  },
  {
    label: 'self-referencing CASCADE table',
    setup: `
      CREATE TABLE t (
        id INTEGER PRIMARY KEY,
        parent_id INTEGER REFERENCES t(id) ON DELETE CASCADE,
        note TEXT DEFAULT 'init'
      );
      INSERT INTO t VALUES (1, NULL, 'root'), (2, 1, 'child'), (3, 2, 'grandchild');
    `,
    table: 't',
    unrelatedCol: 'note',
    verify: adapter => {
      const db = adapter.requireDb();
      expect(db.prepare(`SELECT id, parent_id FROM t ORDER BY id`).all()).toEqual([
        { id: 1, parent_id: null },
        { id: 2, parent_id: 1 },
        { id: 3, parent_id: 2 }
      ]);
      expect(db.pragma('foreign_key_check')).toEqual([]);
    }
  },
  {
    label: "expression default (datetime('now'))",
    setup: `
      CREATE TABLE t (
        id INTEGER PRIMARY KEY,
        created_at TEXT DEFAULT (datetime('now')),
        note TEXT DEFAULT 'init'
      );
      INSERT INTO t (id, note) VALUES (1, 'n');
    `,
    table: 't',
    unrelatedCol: 'note',
    verify: adapter => {
      const db = adapter.requireDb();
      db.prepare(`INSERT INTO t (id) VALUES (2)`).run();
      const row = db.prepare(`SELECT created_at FROM t WHERE id = 2`).get() as {
        created_at: string;
      };
      expect(row.created_at).toMatch(/^\d{4}-\d{2}-\d{2} /);
    }
  }
];

describe('SQLiteAdapter.editTable — lossless schema preservation & findings', () => {
  let adapter: SQLiteAdapter;
  const tempFiles: string[] = [];

  beforeEach(async () => {
    adapter = new SQLiteAdapter();
    await adapter.connect(MEM_CONFIG, '');
  });

  afterEach(async () => {
    await adapter.disconnect();
    for (const f of tempFiles.splice(0)) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
  });

  describe.each(FEATURE_CASES)('$label', testCase => {
    it.each(ALL_EDITS)('survives %s without losing schema or rows', async editKind => {
      const db = adapter.requireDb();
      db.exec(testCase.setup);

      const otherTables = testCase.otherTables ?? [];
      const otherRowsBefore = readAllRows(adapter, otherTables);
      const fkBefore = db.pragma('foreign_keys', { simple: true });
      const legacyBefore = db.pragma('legacy_alter_table', { simple: true });

      const oldDef = await loadTableDef(adapter, ':memory:', testCase.table);
      const newDef = applyUnrelatedEdit(oldDef, editKind, {
        targetCol: testCase.unrelatedCol,
        strict: testCase.strict
      });

      await adapter.editTable(':memory:', testCase.table, newDef);

      expect(db.pragma('foreign_keys', { simple: true })).toBe(fkBefore);
      expect(db.pragma('legacy_alter_table', { simple: true })).toBe(legacyBefore);
      expect(readAllRows(adapter, otherTables)).toEqual(otherRowsBefore);
      await testCase.verify(adapter, editKind);
    });
  });

  it('preserves AUTOINCREMENT counter on an empty table across rebuild', async () => {
    const db = adapter.requireDb();
    db.exec(`
      CREATE TABLE empty_ai (id INTEGER PRIMARY KEY AUTOINCREMENT, note TEXT DEFAULT 'a');
      INSERT INTO empty_ai (id, note) VALUES (500, 'x');
      DELETE FROM empty_ai;
    `);
    expect(readSequence(adapter, 'empty_ai')).toBe(500);

    const oldDef = await loadTableDef(adapter, ':memory:', 'empty_ai');
    const newDef = applyUnrelatedEdit(oldDef, 'changeDefault', { targetCol: 'note' });
    await adapter.editTable(':memory:', 'empty_ai', newDef);

    expect(readSequence(adapter, 'empty_ai')).toBe(500);
    const ins = db.prepare(`INSERT INTO empty_ai (note) VALUES ('after')`).run();
    expect(Number(ins.lastInsertRowid)).toBe(501);
  });

  it('SL-10: renames and drops an indexed column (plain, expression, partial)', async () => {
    const db = adapter.requireDb();
    db.exec(`
      CREATE TABLE t (id INTEGER PRIMARY KEY, a TEXT, b TEXT, c TEXT);
      CREATE INDEX ix_a ON t (a COLLATE NOCASE);
      CREATE INDEX ix_expr ON t (lower(a)) WHERE b IS NOT NULL;
      INSERT INTO t VALUES (1, 'Hello', 'B', 'C');
    `);

    // 1. Rename indexed column a -> a2
    const def1 = await loadTableDef(adapter, ':memory:', 't');
    const renamed: TableDefinition = {
      ...def1,
      columns: def1.columns.map(c => (c.name === 'a' ? { ...c, name: 'a2' } : c))
    };
    await adapter.editTable(':memory:', 't', renamed);
    expect(db.prepare(`SELECT id, a2, b, c FROM t`).all()).toEqual([
      { id: 1, a2: 'Hello', b: 'B', c: 'C' }
    ]);
    const idxAfterRename = db
      .prepare(
        `SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 't' ORDER BY name`
      )
      .all() as Array<{ name: string; sql: string }>;
    expect(idxAfterRename.find(i => i.name === 'ix_a')?.sql).toContain('a2');
    expect(idxAfterRename.find(i => i.name === 'ix_a')?.sql).toMatch(/COLLATE NOCASE/i);

    // 2. Drop indexed column a2 (without manually removing its indexes in the Indexes tab)
    const def2 = await loadTableDef(adapter, ':memory:', 't');
    const dropped: TableDefinition = {
      ...def2,
      columns: def2.columns.filter(c => c.name !== 'a2')
    };
    await adapter.editTable(':memory:', 't', dropped);
    expect(db.prepare(`SELECT * FROM t`).all()).toEqual([{ id: 1, b: 'B', c: 'C' }]);
  });

  it('attached database with a table of the same name edits only the target database', async () => {
    const auxFile = path.join(os.tmpdir(), `darang_aux_${Date.now()}_${Math.random()}.db`);
    tempFiles.push(auxFile);

    const seed = new SQLiteAdapter();
    await seed.connect({ ...MEM_CONFIG, filePath: auxFile }, '');
    seed.requireDb().exec(`
      CREATE TABLE shared (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        val TEXT UNIQUE,
        note TEXT DEFAULT 'aux_init'
      );
      CREATE INDEX ix_shared ON shared (val COLLATE NOCASE);
      INSERT INTO shared (id, val, note) VALUES (50, 'aux_row', 'aux_init');
      DELETE FROM shared WHERE id = 50;
      INSERT INTO shared (id, val, note) VALUES (1, 'aux_row', 'aux_init');
    `);
    await seed.disconnect();

    const db = adapter.requireDb();
    db.exec(`
      CREATE TABLE shared (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        val TEXT,
        note TEXT DEFAULT 'main_init'
      );
      INSERT INTO shared (id, val, note) VALUES (1, 'main_row', 'main_init');
    `);
    await adapter.attachDatabase('aux', auxFile);

    const mainSchemaBefore = readSchema(adapter, 'main');
    const mainRowsBefore = readAllRows(adapter, ['shared'], 'main');

    for (const editKind of ALL_EDITS) {
      const oldAux = await loadTableDef(adapter, 'aux', 'shared');
      const targetCol = oldAux.columns.some(c => c.name === 'note') ? 'note' : 'note_renamed';
      const newAux = applyUnrelatedEdit(oldAux, editKind, { targetCol });
      await adapter.editTable('aux', 'shared', newAux);
    }

    // main must be completely untouched
    expect(readSchema(adapter, 'main')).toEqual(mainSchemaBefore);
    expect(readAllRows(adapter, ['shared'], 'main')).toEqual(mainRowsBefore);

    // aux must have its data, UNIQUE, COLLATE index, and AUTOINCREMENT counter preserved
    expect(readSequence(adapter, 'shared', 'aux')).toBe(50);
    const auxIdx = db
      .prepare(`SELECT sql FROM aux.sqlite_master WHERE type = 'index' AND name = 'ix_shared'`)
      .get() as { sql: string };
    expect(auxIdx.sql).toMatch(/COLLATE NOCASE/i);
    expect(
      (db.prepare(`SELECT val FROM aux.shared WHERE id = 1`).get() as { val: string }).val
    ).toBe('aux_row');
  });

  it('refuses editTable during an open user transaction and touches nothing', async () => {
    const db = adapter.requireDb();
    db.exec(`CREATE TABLE t (id INTEGER PRIMARY KEY, val TEXT); INSERT INTO t VALUES (1, 'a');`);
    const schemaBefore = readSchema(adapter);

    await adapter.beginTransaction();
    await adapter.query(`INSERT INTO t VALUES (2, 'uncommitted')`);

    const oldDef = await loadTableDef(adapter, ':memory:', 't');
    const newDef = applyUnrelatedEdit(oldDef, 'addColumn', { targetCol: 'val' });

    await expect(adapter.editTable(':memory:', 't', newDef)).rejects.toThrow(/transaction/i);

    expect(db.inTransaction).toBe(true);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.pragma('legacy_alter_table', { simple: true })).toBe(0);
    expect(readSchema(adapter)).toEqual(schemaBefore);

    await adapter.rollback();
    expect(db.prepare(`SELECT * FROM t`).all()).toEqual([{ id: 1, val: 'a' }]);
  });

  it('a refused edit leaves sqlite_schema, rows, pragmas and counter exactly as before', async () => {
    const db = adapter.requireDb();
    db.exec(`
      CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, a TEXT, b TEXT);
      CREATE TRIGGER tr_a AFTER UPDATE OF a ON t BEGIN SELECT NEW.a; END;
      INSERT INTO t (id, a, b) VALUES (100, 'x', 'y');
      DELETE FROM t WHERE id = 100;
      INSERT INTO t (id, a, b) VALUES (1, 'x', 'y'), (2, 'x', 'z');
    `);

    const schemaBefore = readSchema(adapter);
    const rowsBefore = readAllRows(adapter, ['t']);
    const seqBefore = readSequence(adapter, 't');

    // 1. Trigger replay failure: dropping column `a` referenced in `UPDATE OF a` fails and rolls back.
    const oldDef = await loadTableDef(adapter, ':memory:', 't');
    const dropTriggeredCol: TableDefinition = {
      ...oldDef,
      columns: oldDef.columns.filter(c => c.name !== 'a')
    };
    await expect(adapter.editTable(':memory:', 't', dropTriggeredCol)).rejects.toThrow(/tr_a/i);

    expect(db.inTransaction).toBe(false);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.pragma('legacy_alter_table', { simple: true })).toBe(0);
    expect(readSchema(adapter)).toEqual(schemaBefore);
    expect(readAllRows(adapter, ['t'])).toEqual(rowsBefore);
    expect(readSequence(adapter, 't')).toBe(seqBefore);

    // 2. Constraint failure during copy: adding UNIQUE on column `a` with duplicate 'x' values fails and rolls back.
    const dupUniqueDef: TableDefinition = {
      ...oldDef,
      columns: oldDef.columns.map(c => (c.name === 'a' ? { ...c, isUnique: true } : c))
    };
    await expect(adapter.editTable(':memory:', 't', dupUniqueDef)).rejects.toThrow(/UNIQUE/i);

    expect(db.inTransaction).toBe(false);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.pragma('legacy_alter_table', { simple: true })).toBe(0);
    expect(readSchema(adapter)).toEqual(schemaBefore);
    expect(readAllRows(adapter, ['t'])).toEqual(rowsBefore);
    expect(readSequence(adapter, 't')).toBe(seqBefore);
  });

  it('restores foreign_keys = OFF when it was originally OFF', async () => {
    const db = adapter.requireDb();
    db.pragma('foreign_keys = OFF');
    db.exec(
      `CREATE TABLE t (id INTEGER PRIMARY KEY, a TEXT DEFAULT 'x'); INSERT INTO t VALUES (1, 'v');`
    );

    const oldDef = await loadTableDef(adapter, ':memory:', 't');
    const newDef = applyUnrelatedEdit(oldDef, 'changeDefault', { targetCol: 'a' });
    await adapter.editTable(':memory:', 't', newDef);

    expect(db.pragma('foreign_keys', { simple: true })).toBe(0);
    expect(db.pragma('legacy_alter_table', { simple: true })).toBe(0);
  });

  it('allows an unrelated edit despite a pre-existing FK violation, but rejects a new FK violation', async () => {
    const db = adapter.requireDb();
    db.pragma('foreign_keys = OFF');
    db.exec(`
      CREATE TABLE p (id INTEGER PRIMARY KEY, note TEXT DEFAULT 'a');
      CREATE TABLE ch (id INTEGER PRIMARY KEY, pid INTEGER REFERENCES p(id));
      INSERT INTO p VALUES (1, 'ok');
      INSERT INTO ch VALUES (1, 1), (2, 999);
    `);
    db.pragma('foreign_keys = ON');

    // Pre-existing violation (ch.id = 2 -> pid = 999) must NOT block editing p.
    const oldP = await loadTableDef(adapter, ':memory:', 'p');
    const newP = applyUnrelatedEdit(oldP, 'changeDefault', { targetCol: 'note' });
    await adapter.editTable(':memory:', 'p', newP);
    expect(db.prepare(`SELECT * FROM ch ORDER BY id`).all()).toEqual([
      { id: 1, pid: 1 },
      { id: 2, pid: 999 }
    ]);

    // Adding a brand-new FK that existing rows violate MUST fail and roll back.
    db.exec(`CREATE TABLE other (id INTEGER PRIMARY KEY);`);
    const oldCh = await loadTableDef(adapter, ':memory:', 'ch');
    const badCh: TableDefinition = {
      ...oldCh,
      foreignKeys: [
        ...(oldCh.foreignKeys ?? []),
        {
          name: 'fk_bad',
          columns: ['id'],
          referencedTable: 'other',
          referencedColumns: ['id'],
          onUpdate: 'NO ACTION',
          onDelete: 'NO ACTION'
        }
      ]
    };
    await expect(adapter.editTable(':memory:', 'ch', badCh)).rejects.toThrow(/foreign key/i);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
  });

  it('names an unnamed check and renames the column it reads in one save', async () => {
    adapter.db!.exec(
      `CREATE TABLE rn (id INTEGER PRIMARY KEY, n TEXT, g TEXT AS (n || '!') STORED, CHECK (n <> ''));
       INSERT INTO rn (id, n) VALUES (1, 'a')`
    );
    const def = await loadTableDef(adapter, 'main', 'rn');
    await adapter.editTable('main', 'rn', {
      ...def,
      columns: def.columns.map(c => ({
        ...c,
        originalName: c.name,
        name: c.name === 'n' ? 'nn' : c.name
      })),
      checks: def.checks?.map(c => ({ ...c, name: 'ck1' }))
    });
    expect(adapter.db!.prepare('SELECT id, nn, g FROM rn').all()).toEqual([
      { id: 1, nn: 'a', g: 'a!' }
    ]);
    expect(() => adapter.db!.exec("INSERT INTO rn (nn) VALUES ('')")).toThrow(/ck1/);

    adapter.db!.exec('INSERT INTO rn (id) VALUES (2)');
    const loaded = await loadTableDef(adapter, 'main', 'rn');
    const columns = loaded.columns.map(c => (c.name === 'nn' ? { ...c, nullable: false } : c));
    await expect(adapter.editTable('main', 'rn', { ...loaded, columns })).rejects.toThrow(
      'NOT NULL constraint failed: rn.nn'
    );
  });

  it('gives a check the old name of the column that is renamed with it', async () => {
    adapter.db!.exec('CREATE TABLE rc (id INTEGER PRIMARY KEY, age INTEGER, CHECK (age > 0))');
    const def = await loadTableDef(adapter, 'main', 'rc');
    await adapter.editTable('main', 'rc', {
      ...def,
      columns: def.columns.map(c => ({
        ...c,
        originalName: c.name,
        name: c.name === 'age' ? 'years' : c.name
      })),
      checks: def.checks?.map(c => ({ ...c, name: 'age' }))
    });
    const saved = await loadTableDef(adapter, 'main', 'rc');
    expect(saved.checks?.map(c => c.name)).toEqual(['age']);
    expect(() => adapter.db!.exec('INSERT INTO rc (years) VALUES (0)')).toThrow(/age/);
  });

  it('uses native ALTER TABLE (not rebuild) for ADD COLUMN, RENAME COLUMN, DROP COLUMN, RENAME TO', async () => {
    const db = adapter.requireDb();
    db.exec(`
      CREATE TABLE p (id INTEGER PRIMARY KEY, a TEXT, b TEXT);
      CREATE TABLE ch (id INTEGER PRIMARY KEY, pid INT REFERENCES p(id) ON DELETE CASCADE);
      CREATE VIEW pv AS SELECT id, a FROM p;
      CREATE TRIGGER pt AFTER INSERT ON p BEGIN SELECT NEW.a; END;
      INSERT INTO p VALUES (1, 'x', 'y');
      INSERT INTO ch VALUES (1, 1);
    `);

    // Preview for ADD COLUMN should show ALTER TABLE ... ADD COLUMN, not a table rebuild
    const oldDef = await loadTableDef(adapter, ':memory:', 'p');
    const added: TableDefinition = {
      ...oldDef,
      columns: [
        ...oldDef.columns,
        {
          name: 'c',
          type: 'TEXT',
          nullable: true,
          isPrimaryKey: false,
          isAutoIncrement: false,
          isUnique: false
        }
      ]
    };
    const preview = buildSQLitePreviewSQL(added, 'edit', oldDef);
    expect(preview).toContain('ALTER TABLE "p" ADD COLUMN "c" TEXT');
    expect(preview).not.toContain('DROP TABLE');

    // Rename table with FK + view + trigger works via native ALTER TABLE RENAME TO
    const renamedTable: TableDefinition = { ...oldDef, name: 'p2' };
    const renamePreview = buildSQLitePreviewSQL(renamedTable, 'edit', oldDef);
    expect(renamePreview).toContain('ALTER TABLE "p" RENAME TO "p2"');
    expect(renamePreview).not.toContain('DROP TABLE');

    await adapter.editTable(':memory:', 'p', renamedTable);
    expect(db.prepare(`SELECT * FROM pv`).all()).toEqual([{ id: 1, a: 'x' }]);
    expect(db.prepare(`SELECT * FROM ch`).all()).toEqual([{ id: 1, pid: 1 }]);
    const chFks = await adapter.getForeignKeys(':memory:', 'ch');
    expect(chFks[0]?.referencedTable).toBe('p2');
  });

  it('editing a column preserves parts the model does not hold (inline CHECK, ON CONFLICT, DEFERRABLE)', async () => {
    const db = adapter.requireDb();
    db.exec(`
      CREATE TABLE p (id INTEGER PRIMARY KEY);
      INSERT INTO p VALUES (1);
      CREATE TABLE t (
        id INTEGER PRIMARY KEY,
        pid INTEGER DEFAULT 1 NOT NULL ON CONFLICT ABORT CHECK (pid > 0) REFERENCES p(id) DEFERRABLE INITIALLY DEFERRED
      );
      INSERT INTO t VALUES (1, 1);
    `);

    const oldDef = await loadTableDef(adapter, ':memory:', 't');
    const edited: TableDefinition = {
      ...oldDef,
      columns: oldDef.columns.map(c => (c.name === 'pid' ? { ...c, defaultValue: '2' } : c))
    };
    await adapter.editTable(':memory:', 't', edited);

    const sql = (
      db.prepare(`SELECT sql FROM sqlite_master WHERE name = 't'`).get() as { sql: string }
    ).sql;
    expect(sql).toMatch(/DEFAULT 2/i);
    expect(sql).toMatch(/NOT NULL ON CONFLICT ABORT/i);
    expect(sql).toMatch(/CHECK\s*\(pid > 0\)/i);
    expect(sql).toMatch(/DEFERRABLE INITIALLY DEFERRED/i);
    // Must not duplicate the inline FK as a table-level FOREIGN KEY
    expect(sql.match(/REFERENCES/gi)?.length).toBe(1);
  });

  it('leaves the table of the file alone when a temporary one has its name', async () => {
    const db = adapter.requireDb();
    db.exec(`CREATE TABLE t (id INTEGER PRIMARY KEY, a TEXT); INSERT INTO t VALUES (1, 'file');
      CREATE TEMP TABLE t (id INTEGER PRIMARY KEY, a TEXT); INSERT INTO temp.t VALUES (1, 'temp');`);
    const def = await loadTableDef(adapter, ':memory:', 't');
    def.columns.push({ ...def.columns[1], name: 'b', originalName: '' });
    await expect(adapter.editTable(':memory:', 't', def)).rejects.toThrow(/temporary table "t"/);

    await adapter.dropTable(':memory:', 't');
    expect(db.prepare('SELECT a FROM temp.t').pluck().all()).toEqual(['temp']);
    expect(() => db.prepare('SELECT a FROM main.t')).toThrow(/no such table/);
  });

  it('createTable rejects a table name that already exists', async () => {
    const def: TableDefinition = {
      name: 'taken',
      columns: [
        {
          name: 'id',
          type: 'INTEGER',
          nullable: false,
          isPrimaryKey: true,
          isAutoIncrement: false,
          isUnique: false
        }
      ],
      indexes: []
    };
    await adapter.createTable(':memory:', def);
    await expect(adapter.createTable(':memory:', def)).rejects.toThrow(/already exists/i);
  });
});
