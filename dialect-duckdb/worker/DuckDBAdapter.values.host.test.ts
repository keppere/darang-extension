import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { duckdbCore } from '@ext/dialect-duckdb/shared';
import { DuckDBAdapter } from './DuckDBAdapter';

let dir: string;
let db: DuckDBAdapter;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'darang-duckdb-values-'));
  db = new DuckDBAdapter();
  const config: ConnectionConfig = {
    id: 'c',
    name: 'c',
    dialect: 'duckdb',
    host: '',
    port: 0,
    user: '',
    filePath: ':memory:'
  };
  await db.connect(config, '');
});

afterEach(async () => {
  await db.disconnect();
  rmSync(dir, { recursive: true, force: true });
});

const run = (sql: string) => db.query(sql);
const one = async (sql: string) => (await run(sql)).rows[0];

describe('values that are saved in the form the grid has them', () => {
  it.each([
    ['MAP(VARCHAR, INTEGER)', `MAP {'a': 1, 'b': 2}`],
    ['MAP(INTEGER, VARCHAR)', `MAP {1: 'x'}`],
    ['MAP(VARCHAR, INTEGER)[]', `[MAP {'a': 1}]`],
    ['UNION(num INTEGER, str VARCHAR)', `union_value(num := 7)`],
    ['UNION(num INTEGER, str VARCHAR)', `union_value(str := '{"num":1}')`],
    ['UNION(a INTEGER, m MAP(VARCHAR, INTEGER))', `union_value(m := MAP {'k': 1})`],
    ['UNION(a INTEGER[], b VARCHAR)', `union_value(a := [1, 2])`],
    [
      'STRUCT(u UNION(num INTEGER, str VARCHAR), n INTEGER)',
      `{'u': union_value(num := 7), 'n': 1}`
    ],
    [
      'UNION(num INTEGER, str VARCHAR)[]',
      `[7::UNION(num INTEGER, str VARCHAR), 'x'::UNION(num INTEGER, str VARCHAR)]`
    ],
    ['INTEGER[][]', `[[1, 2], [3]]`],
    ['BIT', `'0010110'::BIT`],
    ['DATE', `'-infinity'::DATE`],
    ['DATE', `'infinity'::DATE`],
    ['DATE', `'0044-03-15 (BC)'::DATE`],
    ['TIMESTAMP', `'-infinity'::TIMESTAMP`],
    ['TIMESTAMP', `'0044-03-15 (BC) 01:02:03'::TIMESTAMP`],
    ['TIMESTAMPTZ', `'-infinity'::TIMESTAMPTZ`],
    ['TIMESTAMPTZ', `'0044-03-15 (BC) 01:02:03.5+00'::TIMESTAMPTZ`],
    ['TIMESTAMPTZ', `'12000-01-01 00:00:00+00'::TIMESTAMPTZ`]
  ])('%s: %s', async (type, literal) => {
    await run(`CREATE TABLE t(id INTEGER PRIMARY KEY, v ${type})`);
    await run(`INSERT INTO t VALUES (1, ${literal}), (2, NULL)`);
    const { v } = await one('SELECT v FROM t WHERE id = 1');
    // A cell editor hands back text.
    const typed = typeof v === 'object' ? JSON.stringify(v) : v;
    await db.updateRow('memory::main', 't', { id: 2 }, { v: typed });
    const check = await one(
      `SELECT count(DISTINCT v) AS n, count(DISTINCT v::VARCHAR) AS texts, count(v) AS filled FROM t`
    );
    expect(check).toEqual({ n: 1, texts: 1, filled: 2 });
  });

  it('refuses an insert of a union in no known form instead of storing its text', async () => {
    await run('CREATE TABLE t(id INTEGER PRIMARY KEY, v UNION(num INTEGER, str VARCHAR))');
    await expect(db.insertRow('memory::main', 't', { id: 1, v: '{"nope":1}' })).rejects.toThrow();
    expect((await run('SELECT * FROM t')).rows).toEqual([]);
  });

  it('names a BIT column so that the grid shows no checkbox', async () => {
    await run(`CREATE TABLE t(id INTEGER PRIMARY KEY, v BIT)`);
    const { fields } = await run('SELECT * FROM t');
    await db.buildEditabilityContext(fields);
    expect(fields[1].type).toBe('BITSTRING');
  });

  it('writes maps and unions into an INSERT that loads', async () => {
    const literal = duckdbCore.sqlValue.verbatimLiteral;
    const map = literal({ "it's": 1 }, 'MAP(VARCHAR, INTEGER)');
    const union = literal({ tag: 'num', value: 7 }, 'UNION(num INTEGER, str VARCHAR)');
    expect(await one(`SELECT ${map} AS m, ${union} AS u`)).toEqual({
      m: { "it's": 1 },
      u: { tag: 'num', value: 7 }
    });
    expect(literal('text', 'VARCHAR')).toBeNull();
  });
});

describe('numbers of a JSON file', () => {
  const big = '1180591620717411303425';
  const load = (mode: 'create' | 'append') =>
    db.importNative({
      path: join(dir, 'n.json'),
      database: 'memory',
      schema: 'main',
      table: 't',
      mode
    });

  beforeEach(() =>
    writeFileSync(
      join(dir, 'n.json'),
      `[{"id":1,"big":${big},"price":1.25,"ratio":1.5},{"id":2,"big":-3,"price":null,"ratio":2}]`
    )
  );

  it('are exact in a new table', async () => {
    await load('create');
    expect(await one('SELECT big, ratio, typeof(big) AS type FROM t WHERE id = 1')).toEqual({
      big,
      ratio: 1.5,
      type: 'HUGEINT'
    });
  });

  it.each([
    ['[{"n":1},{"n":1.5}]', 'DOUBLE'],
    ['[{"n":1},{"n":200000000000000000000000000000000000000}]', 'DOUBLE'],
    ['[{"n":100000000000000000000},{"n":null},{}]', 'HUGEINT']
  ])('%s gives a column of %s', async (json, type) => {
    writeFileSync(join(dir, 'n.json'), json);
    await load('create');
    expect(await one('SELECT typeof(any_value(n)) AS type FROM t')).toEqual({ type });
  });

  it('are exact in the types of an existing table', async () => {
    await run('CREATE TABLE t(id INTEGER, big HUGEINT, price DECIMAL(10,2), ratio DOUBLE)');
    await load('append');
    expect(await one('SELECT big, price FROM t WHERE id = 1')).toEqual({
      big,
      price: '1.25'
    });
  });
});

describe('saving a view', () => {
  const view = () =>
    one(`SELECT view_name AS name, sql, comment FROM duckdb_views() WHERE NOT internal`);

  beforeEach(async () => {
    await run('CREATE TABLE t(a INTEGER); INSERT INTO t VALUES (1)');
    await run(`CREATE VIEW v(aa, bb) AS SELECT 1, 2; COMMENT ON VIEW v IS 'it''s mine'`);
  });

  it('keeps its column list and comment, and moves it when it is renamed', async () => {
    const saved = await db.createOrReplaceView(
      'memory',
      { name: 'w', body: 'SELECT 3, 4' },
      'main',
      'v'
    );
    expect(saved).toMatchObject({ isRenamed: true });
    expect(await view()).toMatchObject({ name: 'w', comment: `it's mine` });
    expect(await one('SELECT * FROM w')).toEqual({ aa: 3, bb: 4 });
  });

  it('leaves the old view when the new name is taken or the body is wrong', async () => {
    const before = await view();
    const save = (name: string, body: string) =>
      db.createOrReplaceView('memory', { name, body }, 'main', 'v');
    await expect(save('t', 'SELECT 1, 2')).rejects.toThrow();
    await expect(save('w', 'SELECT nope')).rejects.toThrow(/nope/);
    expect(await view()).toEqual(before);
  });

  it('does not join a transaction that is open on the connection', async () => {
    await db.beginTransaction('memory::main');
    await db.insertRow('memory::main', 't', { a: 2 });
    await expect(
      db.createOrReplaceView('memory', { name: 'v', body: 'SELECT nope' }, 'main', 'v')
    ).rejects.toThrow(/transaction is open/);
    await db.commit();
    expect((await run('SELECT * FROM t')).rows).toHaveLength(2);
  });

  it('refuses a second statement in the body', async () => {
    await expect(
      db.createOrReplaceView(
        'memory',
        { name: 'v', body: 'SELECT 1 AS a; DELETE FROM t' },
        'main',
        'v'
      )
    ).rejects.toThrow(/one SELECT/);
    expect((await run('SELECT * FROM t')).rows).toHaveLength(1);
  });
});
