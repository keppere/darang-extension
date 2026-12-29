import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { DuckDBAdapter } from './DuckDBAdapter';

let dir: string;
let db: DuckDBAdapter;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'darang-duckdb-tabs-'));
  db = new DuckDBAdapter();
  const config: ConnectionConfig = {
    id: 'c',
    name: 'c',
    dialect: 'duckdb',
    host: '',
    port: 0,
    user: '',
    filePath: join(dir, 'w.duckdb')
  };
  await db.connect(config, '');
  await run('CREATE TABLE t(id INTEGER PRIMARY KEY, name VARCHAR)');
  await run(`INSERT INTO t VALUES (1, 'a'), (2, 'b')`);
});

afterEach(async () => {
  await db.disconnect();
  rmSync(dir, { recursive: true, force: true });
});

const run = (sql: string, database?: string) => db.query(sql, [], database);
const inTab = (sessionKey: string, sql: string, database = 'w::main') =>
  db.query(sql, [], database, undefined, undefined, undefined, undefined, { sessionKey });
const names = async () => (await run('SELECT name FROM t ORDER BY id')).rows.map(r => r.name);

describe('a query tab has a session of its own', () => {
  it('keeps the transaction of one tab apart from another tab and from a grid save', async () => {
    expect((await inTab('one', 'BEGIN')).openTransaction).toBe(true);
    await inTab('one', `UPDATE t SET name = 'open' WHERE id = 1`);

    await db.beginTransaction('w::main');
    await db.updateRow('w::main', 't', { id: 2 }, { name: 'saved' });
    await db.commit();
    const other = await inTab('two', `INSERT INTO t VALUES (3, 'c')`);
    expect(other.openTransaction).toBe(false);

    expect((await inTab('one', 'ROLLBACK')).openTransaction).toBe(false);
    expect(await names()).toEqual(['a', 'saved', 'c']);
  });

  it('ends an aborted transaction with ROLLBACK', async () => {
    await inTab('one', 'BEGIN');
    await expect(inTab('one', 'SELECT nope')).rejects.toThrow(/nope/);
    await expect(inTab('one', 'SELECT 1')).rejects.toThrow(/aborted/);
    expect((await inTab('one', 'ROLLBACK', 'w')).openTransaction).toBe(false);
    expect((await inTab('one', 'SELECT 1 AS one')).rows).toEqual([{ one: 1 }]);
  });

  it('ends an aborted transaction also with a comment before ROLLBACK', async () => {
    await run('CREATE SCHEMA s2');
    await inTab('one', 'BEGIN');
    await expect(inTab('one', 'SELECT nope')).rejects.toThrow(/nope/);
    const ended = await inTab('one', '-- undo\nROLLBACK', 'w::s2');
    expect(ended.openTransaction).toBe(false);
  });

  it('does not start a waiting run of a tab that closed', async () => {
    const slow = inTab('one', 'SELECT count(*) AS n FROM range(3000000000) a, range(100) b');
    const outcomes = Promise.allSettled([slow, inTab('one', `DELETE FROM t`)]);
    await new Promise(resolve => setImmediate(resolve));
    await db.releaseSession('one');
    expect((await outcomes).map(o => o.status)).toEqual(['rejected', 'rejected']);
    expect(await names()).toEqual(['a', 'b']);
  });

  it('commits or rolls back what a closing tab leaves open', async () => {
    await inTab('one', 'BEGIN');
    await inTab('one', `UPDATE t SET name = 'kept' WHERE id = 1`);
    await db.resolveSessionTransaction('one', true);
    expect(await names()).toEqual(['kept', 'b']);

    await inTab('two', 'BEGIN');
    await inTab('two', `UPDATE t SET name = 'lost' WHERE id = 1`);
    await db.releaseSession('two');
    expect(await names()).toEqual(['kept', 'b']);
  });

  it('stops the query of one tab and leaves the others running', async () => {
    const slow = 'SELECT count(*) AS n FROM range(3000000000) a, range(100) b';
    const stopped = db.query(slow, [], 'w', undefined, undefined, undefined, undefined, {
      sessionKey: 'one',
      queryId: 'q1'
    });
    const outcome = expect(stopped).rejects.toMatchObject({ code: 'ECANCEL' });
    const other = inTab('two', 'SELECT count(*) AS n FROM range(300000000)');
    await expect.poll(() => db.cancelQuery('q1')).toBe(true);
    await outcome;
    expect((await other).rows).toEqual([{ n: 300000000 }]);
  });

  it('follows USE and SET schema, and says where USE went', async () => {
    await run('CREATE SCHEMA s2; CREATE TABLE s2.only_here(a INTEGER)');
    await inTab('one', 'USE s2');
    expect((await inTab('one', 'SELECT * FROM only_here')).rows).toEqual([]);

    await inTab('two', `SET schema = 's2'`);
    expect((await inTab('two', 'SELECT * FROM only_here')).rows).toEqual([]);

    await inTab('three', `ATTACH '${join(dir, 'other.duckdb')}' AS other`);
    const moved = await inTab('three', 'USE other');
    expect(moved.sessionDatabase).toBe('other');
    const back = await inTab('three', 'USE w; USE w.main', 'other');
    expect(back.sessionDatabase).toBe('w');
    await inTab('three', 'CREATE TABLE there(a INTEGER)', 'other');
    expect((await db.getTables('other')).map(t => t.name)).toEqual(['there']);
  });

  it('goes back to the schema a request names', async () => {
    await run('CREATE SCHEMA s2; CREATE TABLE s2.t(a INTEGER)');
    expect((await inTab('one', 'SELECT * FROM t', 'w::s2')).fields).toHaveLength(1);
    expect((await inTab('one', 'SELECT * FROM t', 'w')).fields).toHaveLength(2);
  });
});

describe('the table a result can be saved to', () => {
  async function editable(sessionKey: string, sql: string) {
    const { fields } = await inTab(sessionKey, sql);
    const context = await db.buildEditabilityContext(fields);
    const [table] = Object.values(context.tables);
    return {
      canEdit: context.canEdit,
      database: table?.database,
      columns: fields.map(f => f.orgName)
    };
  }

  beforeEach(() =>
    run(`CREATE SCHEMA s2; CREATE TABLE s2.t AS FROM t; ALTER TABLE s2.t ADD PRIMARY KEY (id)`)
  );

  it('is the one the session reads, after SET schema', async () => {
    expect(await editable('one', 'SELECT * FROM t')).toMatchObject({ database: 'w::main' });
    await inTab('one', `SET schema = 's2'`);
    expect(await editable('one', 'SELECT * FROM t')).toMatchObject({
      canEdit: true,
      database: 'w::s2'
    });
  });

  it('is never the stored table that a temporary one hides', async () => {
    await inTab('one', `CREATE TEMP TABLE t(id INTEGER PRIMARY KEY, name VARCHAR)`);
    expect(await editable('one', 'SELECT * FROM t')).toMatchObject({ canEdit: false });
    expect(await editable('one', 'SELECT * FROM main.t')).toMatchObject({
      canEdit: true,
      database: 'w::main'
    });
    expect(await editable('two', 'SELECT * FROM t')).toMatchObject({ canEdit: true });
  });

  it('is none for the rows of two queries', async () => {
    const union = 'SELECT * FROM t WHERE id = 1 UNION ALL SELECT * FROM s2.t WHERE id = 2';
    expect(await editable('one', union)).toMatchObject({ canEdit: false });
    const grouped = 'SELECT id, name FROM t WHERE id = 1 GROUP BY id, name';
    expect(await editable('one', grouped)).toMatchObject({ canEdit: false });
  });

  it('has each column under its own name when two results share one', async () => {
    await run('ALTER TABLE t ADD COLUMN b VARCHAR');
    expect(await editable('one', 'SELECT *, b AS name FROM t')).toMatchObject({
      canEdit: true,
      columns: ['id', 'name', 'b', 'b']
    });
  });
});
