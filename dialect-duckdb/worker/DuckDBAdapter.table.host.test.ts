// createTable / editTable against a real DuckDB. Each edit is made the way the Table Editor makes it: read the table,
// change the definition, hand it back.
import { afterEach, describe, expect, it } from 'vitest';
import type { ColumnDefinition, TableDefinition } from '@shared/types/query.types';
import { planDuckdbEdit } from '@ext/dialect-duckdb/shared';
import { DuckDBAdapter } from './DuckDBAdapter';
import { readTableDefinition } from './DuckDBAdapter.table';

const adapters: DuckDBAdapter[] = [];

async function open(): Promise<DuckDBAdapter> {
  const adapter = new DuckDBAdapter();
  adapters.push(adapter);
  await adapter.connect(
    { id: 'c', name: 'c', dialect: 'duckdb', host: '', port: 0, user: '', filePath: ':memory:' },
    ''
  );
  return adapter;
}

afterEach(async () => {
  for (const a of adapters.splice(0)) await a.disconnect();
});

const col = (
  name: string,
  type: string,
  extra: Partial<ColumnDefinition> = {}
): ColumnDefinition => ({
  name,
  type,
  nullable: true,
  isPrimaryKey: false,
  isAutoIncrement: false,
  isUnique: false,
  ...extra
});

const live = (db: DuckDBAdapter, table: string, schema = 'main') =>
  readTableDefinition(db, 'memory', schema, table);
const clone = (def: TableDefinition): TableDefinition => structuredClone(def);
const rows = async (db: DuckDBAdapter, sql: string) => (await db.query(sql)).rows;

describe('createTable', () => {
  it('creates keys, constraints, indexes and comments that read back the same', async () => {
    const db = await open();
    await db.query('CREATE TABLE parent(id INTEGER PRIMARY KEY)');
    await db.createTable('memory::main', {
      name: 'child',
      comment: 'the child',
      columns: [
        col('id', 'INTEGER', { isPrimaryKey: true, nullable: false }),
        col('pid', 'INTEGER'),
        col('email', 'VARCHAR', { isUnique: true, comment: 'login' }),
        col('qty', 'INTEGER', { defaultValue: '5' }),
        col('price', 'DECIMAL', { length: '10,2' }),
        col('tags', 'VARCHAR', { isArray: true }),
        col('double_qty', 'INTEGER', {
          isGenerated: true,
          generationExpression: 'qty * 2',
          generationType: 'VIRTUAL'
        })
      ],
      indexes: [
        {
          name: 'child_qty',
          columns: ['qty'],
          unique: false,
          indexType: 'BTREE',
          isPrimary: false
        },
        {
          name: 'child_lower_email',
          columns: ['lower(email)'],
          expressions: [true],
          unique: false,
          indexType: 'BTREE',
          isPrimary: false
        }
      ],
      foreignKeys: [
        {
          name: 'child_pid_fk',
          columns: ['pid'],
          referencedTable: 'parent',
          referencedColumns: ['id'],
          onDelete: 'NO ACTION',
          onUpdate: 'NO ACTION'
        }
      ],
      checks: [{ name: 'qty_positive', expression: 'qty >= 0', enforced: true }]
    });

    const def = await live(db, 'child');
    expect(def.comment).toBe('the child');
    expect(def.columns.map(c => [c.name, c.type, c.nullable, c.isPrimaryKey, c.isUnique])).toEqual([
      ['id', 'INTEGER', false, true, false],
      ['pid', 'INTEGER', true, false, false],
      ['email', 'VARCHAR', true, false, true],
      ['qty', 'INTEGER', true, false, false],
      ['price', 'DECIMAL(10,2)', true, false, false],
      ['tags', 'VARCHAR[]', true, false, false],
      ['double_qty', 'INTEGER', true, false, false]
    ]);
    expect(def.columns.find(c => c.name === 'email')?.comment).toBe('login');
    expect(def.columns.find(c => c.name === 'qty')?.defaultValue).toBe('5');
    expect(def.columns.find(c => c.name === 'double_qty')?.isGenerated).toBe(true);
    expect(def.indexes.filter(i => !i.isPrimary && !i.isUniqueConstraint).map(i => i.name)).toEqual(
      ['child_lower_email', 'child_qty']
    );
    // DuckDB accepts a name on a foreign key and discards it: the catalog's name is always <table>_<column>_<ref column>_fkey.
    expect(def.foreignKeys?.map(f => [f.name, f.columns, f.referencedTable])).toEqual([
      ['child_pid_id_fkey', ['pid'], 'parent']
    ]);
    // A CHECK's name is discarded as well; the adapter reports <table>_<column>_check.
    expect(def.checks?.map(c => [c.name, c.expression])).toEqual([
      ['child_qty_check', '(qty >= 0)']
    ]);

    // The constraints are enforced.
    await expect(db.query(`INSERT INTO child(id, pid) VALUES (1, 99)`)).rejects.toThrow(
      /foreign key/i
    );
    await expect(db.query(`INSERT INTO child(id, qty) VALUES (1, -1)`)).rejects.toThrow(/CHECK/i);
    await db.query(`INSERT INTO child(id, email) VALUES (1, 'a@x')`);
    await expect(db.query(`INSERT INTO child(id, email) VALUES (2, 'a@x')`)).rejects.toThrow(
      /Duplicate|unique/i
    );
  });

  it('creates in the schema it is told, with odd names quoted', async () => {
    const db = await open();
    await db.query('CREATE SCHEMA "my ""s"');
    await db.createTable('memory::my "s', {
      name: 'we"ird',
      columns: [col('a b', 'INTEGER', { isPrimaryKey: true, nullable: false })],
      indexes: []
    });
    expect((await db.getTables('memory', 'my "s')).map(t => t.name)).toEqual(['we"ird']);
  });

  it('rolls back everything when one statement fails', async () => {
    const db = await open();
    await expect(
      db.createTable('memory::main', {
        name: 't',
        columns: [col('a', 'INTEGER')],
        indexes: [
          { name: 'bad', columns: ['nope'], unique: false, indexType: 'BTREE', isPrimary: false }
        ]
      })
    ).rejects.toThrow();
    expect((await db.getTables('memory')).map(t => t.name)).toEqual([]);
  });
});

describe('editTable by ALTER', () => {
  it('adds a nullable column, changes a default, adds and drops an index, and keeps the rows', async () => {
    const db = await open();
    await db.query(`CREATE TABLE t(id INTEGER PRIMARY KEY, a INTEGER DEFAULT 1); CREATE INDEX t_a ON t(a);
                    INSERT INTO t VALUES (1, 10)`);
    const def = clone(await live(db, 't'));
    def.columns.find(c => c.name === 'a')!.defaultValue = '2';
    def.columns.push(col('b', 'VARCHAR', { comment: 'bee' }));
    def.indexes = def.indexes.filter(i => i.name !== 't_a');
    def.indexes.push({
      name: 't_b',
      columns: ['b'],
      unique: false,
      indexType: 'BTREE',
      isPrimary: false
    });
    def.comment = 'tee';

    expect(planDuckdbEdit(def, await live(db, 't'), { schema: 'main' }).strategy).toBe('alter');
    await db.editTable('memory::main', 't', def);

    const after = await live(db, 't');
    expect(after.columns.map(c => c.name)).toEqual(['id', 'a', 'b']);
    expect(after.columns[1].defaultValue).toBe('2');
    expect(after.columns[2].comment).toBe('bee');
    expect(after.comment).toBe('tee');
    expect(after.indexes.filter(i => !i.isPrimary).map(i => i.name)).toEqual(['t_b']);
    expect(await rows(db, 'SELECT * FROM t')).toEqual([{ id: 1, a: 10, b: null }]);
  });

  it('does nothing for an unchanged definition', async () => {
    const db = await open();
    await db.query('CREATE TABLE t(id INTEGER PRIMARY KEY, v VARCHAR UNIQUE)');
    const def = await live(db, 't');
    expect(planDuckdbEdit(def, await live(db, 't')).strategy).toBe('none');
    await db.editTable('memory::main', 't', def);
  });
});

describe('editTable by rebuild', () => {
  async function seeded() {
    const db = await open();
    await db.query(`CREATE TABLE t(id INTEGER PRIMARY KEY, name VARCHAR UNIQUE, qty VARCHAR DEFAULT '3', drop_me INT);
                    CREATE INDEX t_qty ON t(qty);
                    INSERT INTO t VALUES (1, 'a', '10', 7), (2, 'b', '20', 8)`);
    return db;
  }

  it('renames a column, changes its type with a cast, drops a column, adds a NOT NULL column with a default', async () => {
    const db = await seeded();
    const def = clone(await live(db, 't'));
    def.columns = def.columns.filter(c => c.name !== 'drop_me');
    Object.assign(
      def.columns.find(c => c.name === 'name')!,
      { name: 'label' }
    );
    Object.assign(
      def.columns.find(c => c.name === 'qty')!,
      { type: 'INTEGER', defaultValue: '0' }
    );
    def.columns.push(col('flag', 'BOOLEAN', { nullable: false, defaultValue: 'false' }));
    def.indexes = def.indexes.map(i => ({
      ...i,
      columns: i.columns.map(c => (c === 'name' ? 'label' : c))
    }));
    def.indexes = def.indexes.filter(i => i.isPrimary || i.isUniqueConstraint);
    def.indexes.push({
      name: 't_qty2',
      columns: ['qty'],
      unique: false,
      indexType: 'BTREE',
      isPrimary: false
    });

    const plan = planDuckdbEdit(def, await live(db, 't'), { schema: 'main' });
    expect(plan.strategy).toBe('rebuild');
    await db.editTable('memory::main', 't', def);

    expect(await rows(db, 'SELECT * FROM t ORDER BY id')).toEqual([
      { id: 1, label: 'a', qty: 10, flag: false },
      { id: 2, label: 'b', qty: 20, flag: false }
    ]);
    const after = await live(db, 't');
    expect(after.columns.map(c => [c.name, c.type, c.nullable])).toEqual([
      ['id', 'INTEGER', false],
      ['label', 'VARCHAR', true],
      ['qty', 'INTEGER', true],
      ['flag', 'BOOLEAN', false]
    ]);
    expect(after.columns.find(c => c.name === 'label')?.isUnique).toBe(true);
    expect(
      after.indexes.filter(i => !i.isPrimary && !i.isUniqueConstraint).map(i => i.name)
    ).toEqual(['t_qty2']);
    expect((await db.getTables('memory')).map(t => t.name)).toEqual(['t']); // the scratch table is gone
  });

  it('renames the table and changes its key', async () => {
    const db = await seeded();
    const def = clone(await live(db, 't'));
    def.name = 'renamed';
    def.columns.find(c => c.name === 'id')!.isPrimaryKey = false;
    def.columns.find(c => c.name === 'name')!.isPrimaryKey = true;
    def.columns.find(c => c.name === 'name')!.nullable = false;
    def.indexes = def.indexes.filter(i => !i.isPrimary && !i.isUniqueConstraint);
    def.columns.find(c => c.name === 'name')!.isUnique = false;
    await db.editTable('memory::main', 't', def);
    expect((await db.getTables('memory')).map(t => t.name)).toEqual(['renamed']);
    expect(await db.getPrimaryKeys('memory', 'renamed')).toEqual(['name']);
    expect(await rows(db, 'SELECT count(*) AS n FROM renamed')).toEqual([{ n: 2 }]);
  });

  it('leaves the table untouched when the copy back fails', async () => {
    const db = await seeded();
    await db.query(`INSERT INTO t VALUES (3, 'c', 'x', NULL)`); // 'x' cannot become an INTEGER
    const def = clone(await live(db, 't'));
    def.columns.find(c => c.name === 'qty')!.type = 'INTEGER';
    await expect(db.editTable('memory::main', 't', def)).rejects.toThrow();
    expect((await live(db, 't')).columns.find(c => c.name === 'qty')?.type).toBe('VARCHAR');
    expect(await rows(db, 'SELECT count(*) AS n FROM t')).toEqual([{ n: 3 }]);
    expect((await db.getTables('memory')).map(t => t.name)).toEqual(['t']);
  });

  it('says which table blocks the rebuild, and changes nothing', async () => {
    const db = await seeded();
    await db.query('CREATE TABLE kid(id INT, tid INT REFERENCES t(id))');
    const def = clone(await live(db, 't'));
    def.columns = def.columns.filter(c => c.name !== 'drop_me');
    await expect(db.editTable('memory::main', 't', def)).rejects.toMatchObject({
      code: 'DUCKDB_DEPENDENCY',
      message: expect.stringContaining('"kid"')
    });
    expect((await live(db, 't')).columns.map(c => c.name)).toContain('drop_me');
    expect(await rows(db, 'SELECT count(*) AS n FROM t')).toEqual([{ n: 2 }]);
  });

  it('refuses while the user has a transaction open', async () => {
    const db = await seeded();
    const def = clone(await live(db, 't'));
    def.columns = def.columns.filter(c => c.name !== 'drop_me');
    await db.beginTransaction();
    await expect(db.editTable('memory::main', 't', def)).rejects.toMatchObject({
      code: 'DUCKDB_TRANSACTION_CONTEXT'
    });
    await db.rollback();
  });

  it('keeps foreign keys and checks through a rebuild', async () => {
    const db = await open();
    await db.query(`CREATE TABLE p(id INT PRIMARY KEY);
                    CREATE TABLE c(id INT PRIMARY KEY, pid INT REFERENCES p(id), n INT CHECK (n > 0), extra INT)`);
    const def = clone(await live(db, 'c'));
    def.columns = def.columns.filter(c => c.name !== 'extra');
    await db.editTable('memory::main', 'c', def);
    const after = await live(db, 'c');
    expect(after.foreignKeys?.map(f => f.referencedTable)).toEqual(['p']);
    expect(after.checks).toHaveLength(1);
    await expect(db.query('INSERT INTO c VALUES (1, 5, 1)')).rejects.toThrow(/foreign key/i);
  });

  it('coalesces existing NULLs to default when column becomes NOT NULL with default (B round 2)', async () => {
    const db = await open();
    await db.query(`CREATE TABLE cust(id INT PRIMARY KEY, name VARCHAR);
                    INSERT INTO cust VALUES (1, NULL), (2, 'Bob')`);

    const def = clone(await live(db, 'cust'));
    const nameCol = def.columns.find(c => c.name === 'name')!;
    nameCol.nullable = false;
    nameCol.defaultValue = "'Unknown'";

    await db.editTable('memory::main', 'cust', def);

    expect(await rows(db, 'SELECT * FROM cust ORDER BY id')).toEqual([
      { id: 1, name: 'Unknown' },
      { id: 2, name: 'Bob' }
    ]);
    const after = await live(db, 'cust');
    expect(after.columns.find(c => c.name === 'name')?.nullable).toBe(false);
  });

  it('fails with constraint error and rolls back when column becomes NOT NULL without default', async () => {
    const db = await open();
    await db.query(`CREATE TABLE cust(id INT PRIMARY KEY, name VARCHAR);
                    INSERT INTO cust VALUES (1, NULL), (2, 'Bob')`);

    const def = clone(await live(db, 'cust'));
    const nameCol = def.columns.find(c => c.name === 'name')!;
    nameCol.nullable = false;
    nameCol.defaultValue = undefined;

    await expect(db.editTable('memory::main', 'cust', def)).rejects.toThrow(
      /NOT NULL constraint failed/i
    );

    // Rolled back cleanly: name is still nullable and data is intact
    expect(await rows(db, 'SELECT * FROM cust ORDER BY id')).toEqual([
      { id: 1, name: null },
      { id: 2, name: 'Bob' }
    ]);
    const after = await live(db, 'cust');
    expect(after.columns.find(c => c.name === 'name')?.nullable).toBe(true);
  });

  it('rebuilds table with inline ENUM column preserving members and data (F-07)', async () => {
    const db = await open();
    await db.query(`CREATE TABLE t_inline(id INT PRIMARY KEY, mood ENUM('sad', 'ok', 'happy'), note VARCHAR);
                    INSERT INTO t_inline VALUES (1, 'ok', 'first')`);

    const initial = await live(db, 't_inline');
    expect(initial.columns.find(c => c.name === 'mood')?.type).toBe("ENUM('sad', 'ok', 'happy')");

    // Rename column note -> remarks (forces rebuild)
    const def = clone(initial);
    const noteCol = def.columns.find(c => c.name === 'note')!;
    noteCol.name = 'remarks';

    await db.editTable('memory::main', 't_inline', def);

    expect(await rows(db, 'SELECT * FROM t_inline')).toEqual([
      { id: 1, mood: 'ok', remarks: 'first' }
    ]);
    const after = await live(db, 't_inline');
    expect(after.columns.find(c => c.name === 'mood')?.type).toBe("ENUM('sad', 'ok', 'happy')");
  });

  it('rebuilds table with NAMED enum type preserving type name and data', async () => {
    const db = await open();
    await db.query(`CREATE TYPE mood_type AS ENUM ('sad', 'ok', 'happy');
                    CREATE TABLE t_named(id INT PRIMARY KEY, mood mood_type, note VARCHAR);
                    INSERT INTO t_named VALUES (1, 'happy', 'first')`);

    const initial = await live(db, 't_named');
    expect(initial.columns.find(c => c.name === 'mood')?.type).toBe('mood_type');

    // Rename column note -> remarks (forces rebuild)
    const def = clone(initial);
    const noteCol = def.columns.find(c => c.name === 'note')!;
    noteCol.name = 'remarks';

    await db.editTable('memory::main', 't_named', def);

    expect(await rows(db, 'SELECT * FROM t_named')).toEqual([
      { id: 1, mood: 'happy', remarks: 'first' }
    ]);
    const after = await live(db, 't_named');
    expect(after.columns.find(c => c.name === 'mood')?.type).toBe('mood_type');
  });

  it('never resolves an enum column to a same-labelled enum type of another schema or an ambiguous one', async () => {
    const db = await open();
    await db.query(`CREATE SCHEMA other;
                    CREATE TYPE other.risk AS ENUM ('low', 'high');
                    CREATE TYPE prio AS ENUM ('low', 'high');
                    CREATE TYPE prio_twin AS ENUM ('urgent', 'normal');
                    CREATE TYPE prio_dup AS ENUM ('urgent', 'normal');
                    CREATE TABLE t_scope(id INT PRIMARY KEY, a prio, b prio_twin);
                    CREATE TABLE other.t_other(id INT PRIMARY KEY, a other.risk)`);

    // main.t_scope: 'prio' is the only same-schema type with these labels, so it is found; the 'urgent'/'normal'
    // labels belong to two types in main, which cannot be told apart, so that column stays inline.
    const main = await live(db, 't_scope');
    expect(main.columns.find(c => c.name === 'a')?.type).toBe('prio');
    expect(main.columns.find(c => c.name === 'b')?.type).toBe("ENUM('urgent', 'normal')");

    // other.t_other must not pick up main.prio (same labels, other schema)
    const other = await readTableDefinition(db, 'memory', 'other', 't_other');
    expect(other.columns.find(c => c.name === 'a')?.type).toBe('"other"."risk"');

    // ...and a rebuild of that table (a rename forces one) finds the type again and keeps the data
    await db.query(`INSERT INTO other.t_other VALUES (1, 'high')`);
    const def = clone(other);
    def.columns.find(c => c.name === 'id')!.name = 'ident';
    await db.editTable('memory::other', 't_other', def);
    expect(await rows(db, 'SELECT * FROM other.t_other')).toEqual([{ ident: 1, a: 'high' }]);
    const rebuilt = await readTableDefinition(db, 'memory', 'other', 't_other');
    expect(rebuilt.columns.find(c => c.name === 'a')?.type).toBe('"other"."risk"');
  });

  it('keeps the type of columns the user did not touch through a rebuild (fixed-size ARRAY stays ARRAY)', async () => {
    const db = await open();
    await db.query(`CREATE TABLE t_types(
      id INT PRIMARY KEY, note VARCHAR, fixed INTEGER[3], flexible INTEGER[], nested INTEGER[3][2],
      tup STRUCT(a INTEGER, b VARCHAR[2]), dec DECIMAL(38,10), ts TIMESTAMP_NS, tz TIMETZ, bits BIT, uid UUID);
      INSERT INTO t_types VALUES (1, 'n', [1,2,3], [4,5], [[1,2,3],[4,5,6]], {'a': 1, 'b': ['x','y']}, 1.5, '2024-01-01 00:00:00.123456789', '10:00:00+02', '0101', uuid())`);
    const before = await live(db, 't_types');
    const def = clone(before);
    def.columns.find(c => c.name === 'note')!.name = 'remarks'; // forces a rebuild
    await db.editTable('memory::main', 't_types', def);
    const after = await live(db, 't_types');
    const typeOf = (d: TableDefinition) => Object.fromEntries(d.columns.map(c => [c.name, c.type]));
    const b = typeOf(before);
    const a = typeOf(after);
    delete b.note;
    delete a.remarks;
    expect(a).toEqual(b);
    expect((await rows(db, 'SELECT fixed, nested FROM t_types'))[0]).toEqual({
      fixed: [1, 2, 3],
      nested: [
        [1, 2, 3],
        [4, 5, 6]
      ]
    });
  });

  it('creates foreign keys normalising unsupported actions like CASCADE to NO ACTION (DUCK-17)', async () => {
    const db = await open();
    await db.query('CREATE TABLE parent(id INTEGER PRIMARY KEY)');
    await db.createTable('memory::main', {
      name: 'child_casc',
      columns: [
        col('id', 'INTEGER', { isPrimaryKey: true, nullable: false }),
        col('pid', 'INTEGER')
      ],
      indexes: [],
      foreignKeys: [
        {
          name: 'fk_child_pid',
          columns: ['pid'],
          referencedTable: 'parent',
          referencedColumns: ['id'],
          onDelete: 'CASCADE',
          onUpdate: 'CASCADE'
        }
      ]
    });

    const def = await live(db, 'child_casc');
    expect(def.foreignKeys).toHaveLength(1);
    expect(def.foreignKeys![0].onDelete).toBe('NO ACTION');
    expect(def.foreignKeys![0].onUpdate).toBe('NO ACTION');
  });
});

describe('what a table change leaves alone', () => {
  /** Saves the definition after `change`, and returns the stored statement before and after. */
  async function edit(
    db: DuckDBAdapter,
    table: string,
    change: (def: TableDefinition) => void
  ): Promise<void> {
    const def = clone(await live(db, table));
    change(def);
    await db.editTable('memory::main', table, def);
  }
  const drop = (def: TableDefinition, name: string) => {
    def.columns = def.columns.filter(c => c.name !== name);
  };
  const rename = (def: TableDefinition, from: string, to: string) => {
    def.columns = def.columns.map(c => (c.name === from ? { ...c, name: to } : c));
  };
  const ddl = async (db: DuckDBAdapter, table: string) =>
    (await rows(db, `SELECT sql FROM duckdb_tables() WHERE table_name = '${table}'`))[0].sql;

  it('keeps collations, nested lists, index comments and generated columns', async () => {
    const db = await open();
    await db.query(
      `CREATE TABLE t(id INTEGER PRIMARY KEY, code VARCHAR COLLATE nocase UNIQUE, tags VARCHAR[][], gone INTEGER,
         twice INTEGER GENERATED ALWAYS AS (id * 2));
       INSERT INTO t(id, code, tags, gone) VALUES (1, 'C1', [['[a, b]', '[c]']], 0);
       CREATE INDEX ix ON t(id, code);
       COMMENT ON INDEX ix IS 'why it''s here'`
    );
    const before = await rows(db, 'SELECT id, code, tags, twice FROM t');
    await edit(db, 't', def => drop(def, 'gone'));
    await edit(db, 't', def => rename(def, 'tags', 'labels'));

    expect(await ddl(db, 't')).toMatch(
      /code VARCHAR COLLATE nocase.*labels VARCHAR\[\]\[\], twice INTEGER GENERATED ALWAYS AS\(+id \* 2\)+/
    );
    expect(await rows(db, 'SELECT id, code, labels AS tags, twice FROM t')).toEqual(before);
    expect(await rows(db, `SELECT id FROM t WHERE code = 'c1'`)).toEqual([{ id: 1 }]);
    expect(await rows(db, 'SELECT comment FROM duckdb_indexes()')).toEqual([
      { comment: `why it's here` }
    ]);
  });

  it('sets a collation', async () => {
    const db = await open();
    await db.query('CREATE TABLE t(id INTEGER, code VARCHAR)');
    await edit(db, 't', def => {
      def.columns[1].collation = 'nocase.noaccent';
    });
    expect((await live(db, 't')).columns[1].collation).toBe('nocase.noaccent');
  });

  it('renames a column that a check, an index expression and a generated column use', async () => {
    const db = await open();
    await db.query(
      `CREATE TABLE t(id INTEGER PRIMARY KEY, name VARCHAR, up VARCHAR GENERATED ALWAYS AS (upper(name)),
         CHECK (length(name) > 0 AND name <> 'name'));
       CREATE INDEX ix ON t(lower(name));
       INSERT INTO t(id, name) VALUES (1, 'a')`
    );
    await edit(db, 't', def => rename(def, 'name', 'full name'));
    expect(await rows(db, 'SELECT id, "full name", up FROM t')).toEqual([
      { id: 1, 'full name': 'a', up: 'A' }
    ]);
    await expect(db.query(`INSERT INTO t(id, "full name") VALUES (2, '')`)).rejects.toThrow(
      /CHECK/
    );
    expect((await live(db, 't')).indexes.find(i => i.name === 'ix')?.columns).toEqual([
      expect.stringContaining('"full name"')
    ]);
  });

  it('rebuilds a table that refers to itself, under another name too', async () => {
    const db = await open();
    await db.query(
      'CREATE TABLE staff(id INTEGER PRIMARY KEY, boss INTEGER REFERENCES staff(id), x INTEGER)'
    );
    // The engine takes a reference only to a row of an earlier statement.
    for (const row of ['(3, NULL, 0)', '(1, 3, 0)', '(2, 1, 0)', '(4, NULL, 0)']) {
      await db.query(`INSERT INTO staff VALUES ${row}`);
    }
    const before = await rows(db, 'SELECT id, boss FROM staff ORDER BY id');
    await edit(db, 'staff', def => {
      drop(def, 'x');
      rename(def, 'id', 'staff_id');
      def.name = 'people';
    });
    expect(await rows(db, 'SELECT staff_id AS id, boss FROM people ORDER BY id')).toEqual(before);
    await expect(db.query('INSERT INTO people VALUES (9, 77)')).rejects.toThrow(/foreign key/i);
    expect((await db.getTables('memory')).map(t => t.name)).toEqual(['people']);
  });
});
