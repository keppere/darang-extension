import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { asReal } from '@ext/dialect-sqlite/shared/family/sqliteValues';
import { D1Adapter } from './D1Adapter';
import { FAKE_CONFIG, FakeD1Api } from './testing/fakeD1Api';

const BIG = '9007199254740993';
const LOWEST = '-9223372036854775808';

describe('D1Adapter values and saves', () => {
  let api: FakeD1Api;
  let adapter: D1Adapter;

  beforeEach(async () => {
    api = new FakeD1Api();
    vi.stubGlobal('fetch', api.fetch);
    adapter = new D1Adapter();
    await adapter.connect(FAKE_CONFIG, '');
  });

  afterEach(() => vi.unstubAllGlobals());

  const read = async (sql: string, params: unknown[] = []) => {
    const result = await adapter.query(sql, params, 'my-db');
    const editability = await adapter.buildEditabilityContext(result.fields, 'my-db');
    return { ...result, editability };
  };

  describe('reading', () => {
    beforeEach(() =>
      api.exec(`
        CREATE TABLE t (id INTEGER PRIMARY KEY, v, b BLOB);
        INSERT INTO t VALUES (9007199254740992, 'other', NULL), (${BIG}, 9e999, x'00FF10'),
          (${LOWEST}, -9e999, NULL), (1, 5.0, NULL);
      `)
    );

    it('gives integers past 2^53, infinity and BLOBs as they are stored', async () => {
      const { rows, messages, fields } = await read('SELECT * FROM t ORDER BY id -- all of it');
      expect(rows).toEqual([
        { id: LOWEST, v: -Infinity, b: null },
        { id: 1, v: 5, b: null },
        { id: '9007199254740992', v: 'other', b: null },
        { id: BIG, v: Infinity, b: Buffer.from([0, 255, 16]) }
      ]);
      expect(messages).toBeUndefined();
      expect(fields.map(f => [f.name, f.type, f.isEditable])).toEqual([
        ['id', 'INTEGER', true],
        ['v', 'ANY', true],
        ['b', 'BLOB', true]
      ]);
    });

    it('reads an alias, a value of the list and a filter with parameters exactly', async () => {
      const { rows, fields } = await read(
        'SELECT x.id AS key, id + 1 AS id, max(id, 0) top FROM "t" x WHERE id > ? LIMIT ?',
        ['9007199254740992', 5]
      );
      expect(rows).toEqual([{ key: BIG, id: '9007199254740994', top: BIG }]);
      expect(fields.map(f => [f.orgName, f.isEditable])).toEqual([
        ['id', true],
        ['id', false],
        ['top', false]
      ]);
    });

    it.each([
      'WITH w AS (SELECT * FROM t) SELECT * FROM w',
      'SELECT * FROM t a JOIN (SELECT 1 AS n)',
      'SELECT id FROM t UNION ALL SELECT id FROM t',
      'SELECT DISTINCT id FROM t'
    ])('names the rounded columns and refuses edits: %s', async sql => {
      const { messages, editability } = await read(sql);
      expect(messages).toContainEqual(
        expect.stringMatching(/rounded, so the values of id can be wrong/)
      );
      expect(editability).toMatchObject({ canEdit: false, canInsert: false });
    });

    it.each([
      'SELECT DISTINCT v FROM t',
      'WITH w AS (SELECT/**/v FROM t) SELECT v FROM w; -- end',
      'SELECT v FROM t UNION ALL SELECT v FROM t',
      'SELECT * FROM (SELECT v FROM t) a JOIN (SELECT 1 AS n)'
    ])('names the columns whose NULL is an infinity: %s', async sql => {
      const { messages, editability } = await read(sql);
      expect(messages).toEqual([expect.stringMatching(/infinity as NULL.* in v /)]);
      expect(editability.canEdit).toBe(false);
    });

    it('takes a NULL for one where there is no infinity', async () => {
      expect((await read('SELECT DISTINCT b FROM t WHERE id = 1')).messages).toBeUndefined();
    });

    it('reads the infinity of a computed value and of a join', async () => {
      expect((await read('SELECT max(v) AS m, 9e999 AS n FROM t WHERE id > 1')).rows).toEqual([
        { m: 'other', n: Infinity }
      ]);
      const joined = await read('SELECT a.v FROM t a JOIN t b ON a.id = b.id WHERE a.id < 0');
      expect(joined.rows).toEqual([{ v: -Infinity }]);
    });

    it.each([
      'SELECT id, v, count(*) FROM t',
      'SELECT id, v FROM t WHERE id > 0 GROUP BY v',
      'SELECT id, v, coalesce(max(id), 0) FROM t'
    ])('does not let one row for many be edited: %s', async sql => {
      expect((await read(sql)).editability.canEdit).toBe(false);
    });

    it.each([
      'SELECT id, v, max(id, 0) FROM t',
      'SELECT id, v, count(*) OVER () FROM t',
      'SELECT id, v, (SELECT count(*) FROM t) FROM t'
    ])('lets the rows of a table be edited beside a value of each: %s', async sql => {
      expect((await read(sql)).editability.canEdit).toBe(true);
    });

    it('reads the value of a named window exactly', async () => {
      const { rows } = await read(
        `SELECT max(id) OVER w FROM t WHERE id = ${BIG} WINDOW w AS (ORDER BY id)`
      );
      expect(rows).toEqual([{ 'max(id) OVER w': BIG }]);
    });

    it('says why the rows of a table cannot be edited when its key stays rounded', async () => {
      const { editability } = await read('SELECT DISTINCT id FROM t');
      expect(editability.tables.t.readOnlyReason).toMatch(/rounded/);
    });

    it('sends one request when nothing can be wrong', async () => {
      api.requests.length = 0;
      await adapter.query('SELECT id FROM t WHERE id = 1', [], 'my-db');
      expect(api.requests).toHaveLength(1);
    });
  });

  describe('results', () => {
    beforeEach(() => api.exec('CREATE TABLE e (id INTEGER PRIMARY KEY, "na me" TEXT)'));

    it('has the columns of an empty table, so that a first row can be added', async () => {
      const { rows, fields, editability } = await read('SELECT * FROM e');
      expect(rows).toEqual([]);
      expect(fields.map(f => f.name)).toEqual(['id', 'na me']);
      expect(editability.canInsert).toBe(true);
    });

    it('shows RETURNING, VALUES and two columns of one name', async () => {
      const returned = await read('INSERT INTO e VALUES (4, \'x\') RETURNING id, "na me"');
      expect(returned.rows).toEqual([{ id: 4, 'na me': 'x' }]);
      expect((await read('VALUES (1, 2), (3, 4)')).rows).toEqual([
        { column1: 1, column2: 2 },
        { column1: 3, column2: 4 }
      ]);
      expect((await read('SELECT 1 AS a, 2 AS a')).rows).toEqual([{ a: 1, 'a (2)': 2 }]);
    });

    it('gives the values of a script to the statements they are for', async () => {
      const { rows } = await read(
        'INSERT INTO e VALUES (?, ?); -- first\nSELECT id FROM e WHERE id = ?; -- end',
        [7, 'q', 7]
      );
      expect(rows).toEqual([{ id: 7 }]);
    });

    it.each([
      ['UPDATE e SET "na me" = ?2 || ?2 WHERE id = ?1', [1, 'v', 2]],
      ['UPDATE e SET "na me" = :v || :v WHERE id = @id', ['v', 1, 2]]
    ])('counts a value once that a statement uses twice: %s', async (sql, params) => {
      api.exec("INSERT INTO e VALUES (1, 'a'), (2, 'b')");
      const { rows } = await read(`${sql}; SELECT * FROM e WHERE id = ?`, params);
      expect(rows).toEqual([{ id: 2, 'na me': 'b' }]);
      expect(api.rows('SELECT "na me" AS n FROM e WHERE id = 1')).toEqual([{ n: 'vv' }]);
    });

    it('gives no rounded id of an inserted row', async () => {
      api.exec(`INSERT INTO e (id) VALUES (${BIG})`);
      expect((await read('INSERT INTO e ("na me") VALUES (\'x\')')).insertId).toBeUndefined();
      expect((await read('INSERT INTO e (id) VALUES (5)')).insertId).toBe(5);
    });

    it('refuses a transaction in words, before any statement of the script runs', async () => {
      await expect(read('INSERT INTO e (id) VALUES (1); BEGIN; SELECT 1')).rejects.toThrow(
        /D1 has no transactions in a query/
      );
      expect(api.rows('SELECT * FROM e')).toEqual([]);
    });
  });

  describe('saving', () => {
    beforeEach(() =>
      api.exec(`
        CREATE TABLE t (id INTEGER PRIMARY KEY, v, name TEXT UNIQUE);
        INSERT INTO t VALUES (9007199254740992, 1, 'a'), (${BIG}, 2, 'b'), (3, 3, 'c');
      `)
    );

    it('changes and deletes exactly the rows it was given, in one request', async () => {
      const { rows } = await read('SELECT * FROM t ORDER BY id');
      api.requests.length = 0;
      await adapter.beginTransaction('my-db');
      await adapter.deleteRow('my-db', 't', { id: rows[2].id });
      await adapter.updateRow('my-db', 't', { id: rows[1].id }, { v: Buffer.from([1, 0]) });
      await adapter.updateRow('my-db', 't', { id: 3 }, { v: 7, name: 'why?' });
      await adapter.insertRow('my-db', 't', { id: 4, v: true });
      await adapter.commit();
      expect(api.requests).toHaveLength(1);
      expect(api.rows('SELECT id, v, typeof(v) AS type, name FROM t')).toEqual([
        { id: 3n, v: 7n, type: 'integer', name: 'why?' },
        { id: 4n, v: 1n, type: 'integer', name: null },
        { id: 9007199254740992n, v: new Uint8Array([1, 0]), type: 'blob', name: 'a' }
      ]);
    });

    it('saves nothing when a row is gone or a later statement fails', async () => {
      const before = api.rows('SELECT * FROM t');
      await adapter.beginTransaction('my-db');
      await adapter.updateRow('my-db', 't', { id: 3 }, { v: 0 });
      await adapter.updateRow('my-db', 't', { id: "it's" }, { v: 0 });
      await expect(adapter.commit()).rejects.toThrow(
        /^The row id = it's in t no longer exists, or its key was changed/
      );
      await adapter.beginTransaction('my-db');
      await adapter.updateRow('my-db', 't', { id: 3 }, { v: 0 });
      await adapter.insertRow('my-db', 't', { id: 9, name: 'a' });
      await expect(adapter.commit()).rejects.toThrow(/UNIQUE constraint failed/);
      expect(api.rows('SELECT * FROM t')).toEqual(before);
    });

    it.each([
      ['a long statement', `UPDATE t SET name = '${'x'.repeat(100_000)}'`, []],
      ['too many values', `SELECT ${Array(101).fill('?').join()}`, Array(101).fill('x')]
    ])('refuses %s of a change before anything is sent', async (_, sql, params) => {
      await adapter.beginTransaction('my-db');
      await adapter.updateRow('my-db', 't', { id: 3 }, { v: 0 });
      adapter.bufferWrite('my-db', sql, params);
      api.requests.length = 0;
      await expect(adapter.commit()).rejects.toThrow(/^Nothing was sent/);
      expect(api.requests).toEqual([]);
    });

    it.each(['?', ':v'])('keeps the type of every value it binds to %s', async placeholder => {
      api.exec('CREATE TABLE k (n INTEGER PRIMARY KEY, v)');
      const values = [
        7,
        -7,
        asReal(5),
        1.5,
        Infinity,
        asReal(-Infinity),
        asReal(-0),
        -(2n ** 63n),
        2n ** 62n,
        false,
        null,
        '7'
      ];
      for (const value of values)
        await adapter.query(`INSERT INTO k (v) VALUES(${placeholder})`, [value], 'my-db');
      expect(api.rows('SELECT v, typeof(v) AS t FROM k ORDER BY n').map(r => [r.v, r.t])).toEqual([
        [7n, 'integer'],
        [-7n, 'integer'],
        [5, 'real'],
        [1.5, 'real'],
        [Infinity, 'real'],
        [-Infinity, 'real'],
        [-0, 'real'],
        [-(2n ** 63n), 'integer'],
        [2n ** 62n, 'integer'],
        [0n, 'integer'],
        [null, 'null'],
        ['7', 'text']
      ]);
    });
  });

  describe('views', () => {
    it('keeps the view when the new text names a missing table', async () => {
      api.exec('CREATE TABLE t (a); CREATE VIEW v AS SELECT a FROM t');
      const save = (body: string) =>
        adapter.createOrReplaceView('my-db', { name: 'v', body }, undefined, 'v');
      await expect(save('SELECT * FROM nothere')).rejects.toThrow(/no such table/);
      expect(api.rows("SELECT sql FROM sqlite_master WHERE name = 'v'")).toEqual([
        { sql: 'CREATE VIEW v AS SELECT a FROM t' }
      ]);
      await save('SELECT a AS b FROM t');
      expect((await read('SELECT * FROM v')).fields.map(f => f.name)).toEqual(['b']);
    });
  });
});
