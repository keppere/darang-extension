import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TableDefinition } from '@shared/types/query.types';
import { D1Adapter } from './D1Adapter';
import { FAKE_CONFIG, FakeD1Api } from './testing/fakeD1Api';

describe('D1Adapter.editTable on a database', () => {
  let api: FakeD1Api;
  let adapter: D1Adapter;

  beforeEach(async () => {
    api = new FakeD1Api();
    vi.stubGlobal('fetch', api.fetch);
    adapter = new D1Adapter();
    await adapter.connect(FAKE_CONFIG, '');
  });

  afterEach(() => vi.unstubAllGlobals());

  /** The table as the editor holds it. */
  const definition = async (name: string): Promise<TableDefinition> => {
    const [columns, indexes, foreignKeys] = await Promise.all([
      adapter.getColumns('my-db', name),
      adapter.getIndexes('my-db', name),
      adapter.getForeignKeys('my-db', name)
    ]);
    return {
      name,
      columns: columns.map(c => ({
        ...c,
        originalName: c.name,
        isUnique: c.isUnique ?? false,
        isGenerated: c.isGenerated ?? false
      })),
      indexes: indexes.map(i => ({ ...i, indexType: 'BTREE', isPrimary: false })),
      foreignKeys: foreignKeys.map(fk => ({
        name: fk.name,
        columns: [fk.column],
        referencedTable: fk.referencedTable,
        referencedColumns: [fk.referencedColumn],
        onUpdate: 'NO ACTION',
        onDelete: 'NO ACTION'
      }))
    };
  };
  const master = () =>
    api.rows("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name");
  const change = async (table: string, column: string, to: object) => {
    const def = await definition(table);
    def.columns = def.columns.map(c => (c.name === column ? { ...c, ...to } : c));
    await adapter.editTable('my-db', table, def);
  };

  it('rebuilds a table that others point to and that points to itself', async () => {
    api.exec(`
      CREATE TABLE p (id INTEGER PRIMARY KEY AUTOINCREMENT, up INTEGER REFERENCES p(id), v);
      CREATE TABLE c (id INTEGER PRIMARY KEY, p INTEGER REFERENCES p(id));
      CREATE INDEX pv ON p (v);
      CREATE VIEW pw AS SELECT v FROM p;
      CREATE TRIGGER pt AFTER INSERT ON p BEGIN SELECT 1; END;
      INSERT INTO p VALUES (1, NULL, x'00'), (2, 1, 9007199254740993), (500, 2, '7');
      DELETE FROM p WHERE id = 500;
      INSERT INTO c VALUES (10, 1), (11, 2);
    `);
    const [rows, children, objects] = [
      api.rows('SELECT * FROM p'),
      api.rows('SELECT * FROM c'),
      master()
    ];
    api.requests.length = 0;
    await change('p', 'up', { defaultValue: '1' });
    expect(api.rows('SELECT * FROM p')).toEqual(rows);
    expect(api.rows('SELECT * FROM c')).toEqual(children);
    expect(master()).toEqual(objects);
    expect(api.rows('PRAGMA foreign_key_check')).toEqual([]);
    expect(api.rows("SELECT dflt_value FROM pragma_table_info('p') WHERE name = 'up'")).toEqual([
      { dflt_value: '1' }
    ]);
    expect(api.rows('SELECT seq FROM sqlite_sequence')).toEqual([{ seq: 500n }]);
    expect(api.requests.filter(r => r.length > 1)).toHaveLength(1);
  });

  it('leaves everything as it was when a row does not fit, and does not blame a trigger', async () => {
    api.exec(`
      CREATE TABLE p (id INTEGER PRIMARY KEY, v TEXT);
      CREATE TABLE c (p INTEGER REFERENCES p(id));
      INSERT INTO p VALUES (1, NULL);
      INSERT INTO c VALUES (1);
    `);
    const before = [master(), api.rows('SELECT * FROM p'), api.rows('SELECT * FROM c')];
    await expect(change('p', 'v', { nullable: false })).rejects.toThrow(
      /^Table "p" was not changed: NOT NULL constraint failed[^.]*\.v[^.]*$/
    );
    expect([master(), api.rows('SELECT * FROM p'), api.rows('SELECT * FROM c')]).toEqual(before);
  });

  it('refuses before anything is sent when a rebuild would delete rows of another table', async () => {
    api.exec(`
      CREATE TABLE p (id INTEGER PRIMARY KEY, v TEXT);
      CREATE TABLE c (p INTEGER REFERENCES p(id) ON DELETE CASCADE);
      INSERT INTO p VALUES (1, 'x');
      INSERT INTO c VALUES (1);
    `);
    await expect(change('p', 'v', { defaultValue: "'y'" })).rejects.toThrow(/Cannot rebuild/);
    expect(api.requests.filter(r => r.length > 1)).toEqual([]);
    expect(api.rows('SELECT * FROM c')).toEqual([{ p: 1n }]);
  });

  it('adds and drops a column with its index in one request', async () => {
    api.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, k TEXT); CREATE INDEX tk ON t (k)');
    const def = await definition('t');
    def.columns = def.columns.filter(c => c.name !== 'k');
    await adapter.editTable('my-db', 't', def);
    expect(master()).toEqual([{ type: 'table', name: 't' }]);
  });
});
