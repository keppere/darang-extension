import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import type { TriggerDefinition } from '@shared/types/query.types';
import { SQLiteAdapter } from './SQLiteAdapter';

let folder: string;
let adapter: SQLiteAdapter;

function createFile(name: string, sql: string): string {
  const path = join(folder, name);
  const db = new Database(path);
  db.exec(sql);
  db.close();
  return path;
}

/** What another program finds in the file. */
function inFile(name: string, sql: string): unknown[] {
  const db = new Database(join(folder, name), { readonly: true });
  try {
    return db.prepare(sql).raw().all();
  } finally {
    db.close();
  }
}

const objects = (name: string) =>
  inFile(name, "SELECT name, sql FROM sqlite_master WHERE type IN ('view', 'trigger') ORDER BY 1");

async function open(path: string): Promise<void> {
  const config: ConnectionConfig = {
    id: 'objects',
    name: 'objects',
    dialect: 'sqlite',
    filePath: path,
    host: '',
    port: 0,
    user: ''
  };
  await adapter.connect(config, '');
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'darang-sqlite-objects-'));
  adapter = new SQLiteAdapter();
});

afterEach(async () => {
  await adapter.disconnect();
  rmSync(folder, { recursive: true, force: true });
});

describe('rows of an attached database', () => {
  const ROWS = 'SELECT * FROM t ORDER BY 1';

  beforeEach(async () => {
    const main = createFile(
      'own.db',
      "CREATE TABLE t (id INTEGER PRIMARY KEY, n TEXT); INSERT INTO t VALUES (1, 'own1'), (2, 'own2');"
    );
    const other = createFile(
      'other.db',
      "CREATE TABLE t (code TEXT PRIMARY KEY, n TEXT, up TEXT AS (upper(n))); INSERT INTO t VALUES ('a', 'x'), ('b', 'y');"
    );
    await open(main);
    await adapter.query(`ATTACH '${other}' AS "Lib 1"`);
  });

  it('writes to the database that is named, and to no other', async () => {
    await adapter.updateRow('Lib 1', 't', { code: 'a' }, { n: 'changed' });
    await adapter.deleteRow('lib 1', 't', { code: 'b' });
    await adapter.insertRow('Lib 1', 't', { code: 'c', n: 'new' });
    expect(inFile('other.db', 'SELECT code, n FROM t ORDER BY 1')).toEqual([
      ['a', 'changed'],
      ['c', 'new']
    ]);
    expect(inFile('own.db', ROWS)).toEqual([
      [1, 'own1'],
      [2, 'own2']
    ]);
  });

  it('takes the file name, `main` and no name for the file of the connection', async () => {
    await adapter.updateRow('own', 't', { id: 1 }, { n: 'a' });
    await adapter.updateRow('main', 't', { id: 2 }, { n: 'b' });
    await adapter.insertRow('', 't', { id: 3, n: 'c' });
    expect(inFile('own.db', ROWS)).toEqual([
      [1, 'a'],
      [2, 'b'],
      [3, 'c']
    ]);
  });

  it('tells a temporary table from one of the file', async () => {
    await adapter.query('CREATE TEMP TABLE t (id INTEGER PRIMARY KEY, n TEXT)');
    await adapter.query("INSERT INTO temp.t VALUES (1, 'temporary')");
    await adapter.updateRow('main', 't', { id: 1 }, { n: 'file' });
    await adapter.updateRow('temp', 't', { id: 1 }, { n: 'still temporary' });
    expect(inFile('own.db', ROWS)).toEqual([
      [1, 'file'],
      [2, 'own2']
    ]);
    expect((await adapter.query('SELECT n FROM temp.t')).rows).toEqual([{ n: 'still temporary' }]);
  });

  it('refuses a database that is not there, or no longer', async () => {
    await expect(adapter.deleteRow('nowhere', 't', { id: 1 })).rejects.toThrow(/nowhere/);
    await adapter.query('DETACH "Lib 1"');
    await expect(adapter.deleteRow('Lib 1', 't', { id: 1 })).rejects.toThrow(/Lib 1/);
    await expect(adapter.getColumns('Lib 1', 't')).rejects.toThrow(/Lib 1/);
    expect(inFile('own.db', 'SELECT count(*) FROM t')).toEqual([[2]]);
  });

  it('refuses a name that two databases have', async () => {
    await adapter.query(`ATTACH '${join(folder, 'other.db')}' AS own`);
    await expect(adapter.deleteRow('own', 't', { id: 1 })).rejects.toThrow(/own/);
    await adapter.deleteRow('main', 't', { id: 1 });
    expect(inFile('own.db', ROWS)).toEqual([[2, 'own2']]);
  });

  it('reads the key and the generated columns from the database of the columns', async () => {
    const { fields } = await adapter.query('SELECT * FROM "Lib 1".t');
    const { tables } = await adapter.buildEditabilityContext(fields, 'own');
    expect(tables.t).toMatchObject({ database: 'Lib 1', pkColumns: ['code'], pkInResult: true });
    expect(tables.t.generatedColumns).toEqual(new Set(['up']));
  });

  it('keeps two tables of one name read-only, since a cell cannot be tied to one of them', async () => {
    const { fields } = await adapter.query(
      'SELECT a.id, a.n, b.code, b.n FROM main.t a JOIN "Lib 1".t b'
    );
    const context = await adapter.buildEditabilityContext(fields, 'own');
    expect(context).toMatchObject({ canEdit: false, canInsert: false });
    expect(context.tables.t.readOnlyReason).toMatch(/more than one database/);
  });

  it('does not take a computed column for one of the table, whatever its name', async () => {
    const { fields } = await adapter.query('SELECT code, n, n || 1 AS more FROM "Lib 1".t');
    const context = await adapter.buildEditabilityContext(fields, 'own');
    expect(context.tables.t).toMatchObject({ database: 'Lib 1', pkInResult: true });
    expect(fields.map(f => f.isEditable)).toEqual([true, true, false]);

    const shifted = await adapter.query('SELECT id + 1 AS id, n FROM t');
    expect(await adapter.buildEditabilityContext(shifted.fields, 'own')).toMatchObject({
      canEdit: false,
      canInsert: false
    });
  });

  it('stores an integer as one in a column without a type', async () => {
    await adapter.query('CREATE TABLE loose (id INTEGER PRIMARY KEY, v)');
    await adapter.insertRow('own', 'loose', { id: 1, v: 7 });
    await adapter.insertRow('own', 'loose', { id: 2, v: 7.5 });
    await adapter.updateRow('own', 'loose', { id: 2 }, { v: -3 });
    await adapter.query('INSERT INTO loose VALUES (?, ?)', [3, 1e300]);
    const { rows } = await adapter.query('SELECT typeof(v) AS t FROM loose ORDER BY id');
    expect(rows.map(row => row.t)).toEqual(['integer', 'integer', 'real']);
  });

  it('quotes a name that has a quote in it', async () => {
    await adapter.query('CREATE TABLE "a""b" ("k""1" INTEGER PRIMARY KEY, "v""1" TEXT)');
    await adapter.insertRow('main', 'a"b', { 'k"1': 1, 'v"1': 'x' });
    await adapter.updateRow('main', 'a"b', { 'k"1': 1 }, { 'v"1': 'y' });
    expect(inFile('own.db', 'SELECT * FROM "a""b"')).toEqual([[1, 'y']]);
    expect(await adapter.getPrimaryKeys('main', 'a"b')).toEqual(['k"1']);
    await adapter.deleteRow('main', 'a"b', { 'k"1': 1 });
    expect(inFile('own.db', 'SELECT * FROM "a""b"')).toEqual([]);
  });
});

describe('saving a view', () => {
  beforeEach(async () => {
    await open(
      createFile(
        'views.db',
        `CREATE TABLE t (id INTEGER PRIMARY KEY, n TEXT);
         CREATE VIEW "as is" (aa, "b,b") AS SELECT id, n FROM t;
         CREATE TRIGGER ins INSTEAD OF INSERT ON "as is" BEGIN INSERT INTO t (n) VALUES (new."b,b"); END;
         CREATE TRIGGER del INSTEAD OF DELETE ON "as is" BEGIN DELETE FROM t WHERE id = old.aa; END;
         CREATE VIEW plain AS SELECT 1 AS one;`
      )
    );
  });

  it('reads the SELECT behind a name and a column list that look like keywords', async () => {
    expect((await adapter.getView('views', 'as is')).body).toBe('SELECT id, n FROM t');
  });

  it('keeps the column list and the triggers', async () => {
    await adapter.createOrReplaceView(
      'views',
      { name: 'as is', body: 'SELECT id, upper(n) FROM t -- loud' },
      undefined,
      'as is'
    );
    expect(await adapter.getTriggers('views')).toHaveLength(2);
    await adapter.query('INSERT INTO "as is" ("b,b") VALUES (\'x\')');
    expect(inFile('views.db', 'SELECT aa, "b,b" FROM "as is"')).toEqual([[1, 'X']]);
  });

  it.each([
    ['a broken SELECT', { name: 'as is', body: 'SELECT id, n FROM t (' }],
    ['another number of columns than its list', { name: 'as is', body: 'SELECT id FROM t' }],
    ['the name of another view', { name: 'plain', body: 'SELECT id, n FROM t' }],
    ['the name of a table', { name: 't', body: 'SELECT 1, 2' }]
  ])('leaves everything as it was after %s', async (_case, definition) => {
    const before = objects('views.db');
    await expect(
      adapter.createOrReplaceView('views', definition, undefined, 'as is')
    ).rejects.toThrow();
    expect(objects('views.db')).toEqual(before);
  });

  it('moves a view to its new name, with its triggers', async () => {
    const result = await adapter.createOrReplaceView(
      'views',
      { name: 'moved', body: 'SELECT id, n FROM t' },
      undefined,
      'as is'
    );
    expect(result).toMatchObject({ isRenamed: true });
    await adapter.query('INSERT INTO moved ("b,b") VALUES (\'x\')');
    expect(inFile('views.db', 'SELECT * FROM moved')).toEqual([[1, 'x']]);
    expect(inFile('views.db', "SELECT 1 FROM sqlite_master WHERE name = 'as is'")).toEqual([]);
  });

  it('refuses a taken name for a new view', async () => {
    const before = objects('views.db');
    await expect(
      adapter.createOrReplaceView('views', { name: 'plain', body: 'SELECT 2' })
    ).rejects.toThrow(/exists/);
    expect(objects('views.db')).toEqual(before);
  });

  it('keeps an open transaction of the user as it is', async () => {
    await adapter.query("BEGIN; INSERT INTO t VALUES (7, 'mine')");
    await expect(
      adapter.createOrReplaceView('views', { name: 'plain', body: 'nonsense' }, undefined, 'plain')
    ).rejects.toThrow();
    await adapter.query('COMMIT');
    expect(inFile('views.db', 'SELECT id FROM t')).toEqual([[7]]);
    expect(inFile('views.db', 'SELECT one FROM plain')).toEqual([[1]]);
  });
});

describe('saving a trigger', () => {
  const definition: TriggerDefinition = {
    name: 'one',
    event: 'INSERT',
    timing: 'AFTER',
    table: 't',
    body: 'BEGIN SELECT 1; END'
  };

  beforeEach(async () => {
    await open(
      createFile(
        'triggers.db',
        `CREATE TABLE t (id INTEGER PRIMARY KEY);
         CREATE TRIGGER one AFTER INSERT ON t BEGIN SELECT 1; END;
         CREATE TRIGGER two AFTER INSERT ON t BEGIN SELECT 2; END;`
      )
    );
  });

  it.each([
    ['a broken body', { ...definition, body: 'BEGIN nonsense; END' }],
    ['a taken name', { ...definition, name: 'two' }]
  ])('leaves everything as it was after %s', async (_case, refused) => {
    const before = objects('triggers.db');
    await expect(adapter.updateTrigger('triggers', 'one', refused)).rejects.toThrow();
    expect(objects('triggers.db')).toEqual(before);
  });

  it('renames a trigger', async () => {
    await adapter.updateTrigger('triggers', 'one', { ...definition, name: 'three' });
    expect((await adapter.getTriggers('triggers')).map(t => t.name)).toEqual(['three', 'two']);
  });
});

describe('views and triggers of an attached database', () => {
  const SAME = `CREATE TABLE t (id INTEGER PRIMARY KEY);
    CREATE VIEW v AS SELECT id FROM t;
    CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; END;`;

  beforeEach(async () => {
    const other = createFile('there.db', SAME);
    await open(createFile('here.db', SAME));
    await adapter.query(`ATTACH '${other}' AS there`);
  });

  it('reads and changes those of the database that is named', async () => {
    const before = objects('here.db');
    await adapter.createOrReplaceView(
      'there',
      { name: 'v', body: 'SELECT id + 1 AS more FROM t' },
      undefined,
      'v'
    );
    const trigger = await adapter.getTrigger('there', 'tr');
    await adapter.updateTrigger('there', 'tr', { ...trigger, name: 'tr2' });
    await adapter.createTrigger('there', {
      ...trigger,
      name: 'tr3',
      body: 'CREATE TRIGGER tr3 AFTER INSERT ON t BEGIN SELECT 3; END'
    });
    expect((await adapter.getView('there', 'v')).body).toContain('id + 1');
    expect((await adapter.getTriggers('there')).map(t => t.name)).toEqual(['tr2', 'tr3']);
    expect(objects('here.db')).toEqual(before);

    await adapter.dropTrigger('there', 'tr2');
    await adapter.dropTrigger('there', 'tr3');
    await adapter.dropView('there', 'v');
    expect(objects('there.db')).toEqual([]);
    expect(objects('here.db')).toEqual(before);
  });
});
