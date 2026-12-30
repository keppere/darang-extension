// D1Adapter against Cloudflare. Runs only when D1_TEST_ACCOUNT_FILE and D1_TEST_TOKEN_FILE name files with the account id and
// an API token that may edit D1. It makes one small database and deletes it at the end.

import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { TableDefinition } from '@shared/types/query.types';
import { asReal } from '@ext/dialect-sqlite/shared/family/sqliteValues';
import { d1ExportRows } from '../shared/exportRows';
import { D1Adapter } from './D1Adapter';
import { FAKE_CONFIG } from './testing/fakeD1Api';

const { D1_TEST_ACCOUNT_FILE, D1_TEST_TOKEN_FILE } = process.env;
const BIG = '9007199254740993';
const LOWEST = '-9223372036854775808';

describe.runIf(D1_TEST_ACCOUNT_FILE && D1_TEST_TOKEN_FILE)('D1Adapter on Cloudflare', () => {
  const database = `uat627_fix_live_${Date.now()}`;
  let accountId = '';
  let token = '';
  let id = '';
  const adapter = new D1Adapter();

  const api = async (method: string, path: string, body?: object) => {
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database${path}`,
      {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body)
      }
    );
    const answer = (await response.json()) as { success: boolean; result: unknown };
    if (!answer.success)
      throw new Error(`${method} ${path || '/'} failed: HTTP ${response.status}`);
    return answer.result;
  };
  /** Runs `sql` beside the adapter, in one request. */
  const exec = (sql: string) => api('POST', `/${id}/query`, { sql });
  const stored = async (sql: string) => {
    const [{ results }] = (await exec(sql)) as { results: Record<string, unknown>[] }[];
    return results;
  };
  const read = (sql: string, params: unknown[] = []) => adapter.query(sql, params, database);

  beforeAll(async () => {
    accountId = readFileSync(D1_TEST_ACCOUNT_FILE!, 'utf8').trim();
    token = readFileSync(D1_TEST_TOKEN_FILE!, 'utf8').trim();
    ({ uuid: id } = (await api('POST', '', { name: database })) as { uuid: string });
    await adapter.connect(
      { ...FAKE_CONFIG, accountId, databaseId: undefined, apiToken: token },
      ''
    );
  }, 60_000);

  afterAll(async () => {
    if (id) await api('DELETE', `/${id}`);
  }, 60_000);

  describe('values and rows', () => {
    beforeEach(() =>
      exec(`
        DROP TABLE IF EXISTS t;
        CREATE TABLE t (id INTEGER PRIMARY KEY, v, b BLOB, name TEXT UNIQUE);
        INSERT INTO t VALUES (9007199254740992, 1, NULL, 'a'), (${BIG}, 9e999, x'00FF10', 'b'),
          (${LOWEST}, 5.0, NULL, 'c');
      `)
    );

    it('reads, changes and deletes exactly the row it was given', async () => {
      const { rows } = await read('SELECT * FROM t ORDER BY id');
      expect(rows).toEqual([
        { id: LOWEST, v: 5, b: null, name: 'c' },
        { id: '9007199254740992', v: 1, b: null, name: 'a' },
        { id: BIG, v: Infinity, b: Buffer.from([0, 255, 16]), name: 'b' }
      ]);
      await adapter.beginTransaction(database);
      await adapter.deleteRow(database, 't', { id: rows[2].id });
      await adapter.updateRow(
        database,
        't',
        { id: rows[1].id },
        { v: -Infinity, b: Buffer.from([1, 0]), name: 'why?' }
      );
      await adapter.insertRow(database, 't', { id: 7, v: 7 });
      await adapter.commit();
      expect(
        await stored('SELECT CAST(id AS TEXT) id, typeof(v) t, v < 0 neg, hex(b) b, name FROM t')
      ).toEqual([
        { id: LOWEST, t: 'real', neg: 0, b: '', name: 'c' },
        { id: '7', t: 'integer', neg: 0, b: '', name: null },
        { id: '9007199254740992', t: 'real', neg: 1, b: '0100', name: 'why?' }
      ]);
    });

    it('saves nothing when a row is gone or a later statement fails', async () => {
      const rows = () => stored('SELECT CAST(id AS TEXT) id, v, name FROM t');
      const before = await rows();
      await adapter.beginTransaction(database);
      await adapter.updateRow(database, 't', { id: LOWEST }, { v: 0 });
      await adapter.updateRow(database, 't', { id: "it's" }, { v: 0 });
      await expect(adapter.commit()).rejects.toThrow(/^The row id = it's in t no longer exists/);
      await adapter.beginTransaction(database);
      await adapter.updateRow(database, 't', { id: LOWEST }, { v: 0 });
      await adapter.insertRow(database, 't', { id: 9, name: 'a' });
      await expect(adapter.commit()).rejects.toThrow(/UNIQUE constraint failed/);
      expect(await rows()).toEqual(before);
    });

    it('exports every value with its type', async () => {
      const plan = await d1ExportRows({
        adapter: adapter,
        database,
        tableName: 't',
        keyCols: ['id'],
        quote: name => adapter.quoteIdentifier(name),
        format: 'connection'
      });
      const { rows } = await read(`SELECT ${plan.select} FROM t ORDER BY id`);
      expect(plan.formatRows(rows).map(row => row.v)).toEqual([asReal(5), 1, asReal(Infinity)]);
    });

    it('has the columns of empty results, RETURNING, VALUES and columns of one name', async () => {
      const names = async (sql: string) => (await read(sql)).fields.map(f => f.name);
      expect(await names('SELECT * FROM t WHERE 0')).toEqual(['id', 'v', 'b', 'name']);
      expect((await read('INSERT INTO t (id) VALUES (3) RETURNING id')).rows).toEqual([{ id: 3 }]);
      expect((await read('VALUES (1, 2)')).rows).toEqual([{ column1: 1, column2: 2 }]);
      expect((await read('SELECT 1 AS a, 2 AS a')).rows).toEqual([{ a: 1, 'a (2)': 2 }]);
    });

    it('names the rounded columns of a query it cannot read exactly', async () => {
      const { messages } = await read('WITH w AS (SELECT id FROM t) SELECT * FROM w');
      expect(messages).toEqual([expect.stringMatching(/values of id can be wrong/)]);
    });
  });

  it('keeps the view when the new text names a missing table', async () => {
    await exec('CREATE TABLE s (a); CREATE VIEW v AS SELECT a FROM s');
    const definition = { name: 'v', body: 'SELECT * FROM nothere' };
    await expect(adapter.createOrReplaceView(database, definition, undefined, 'v')).rejects.toThrow(
      /no such table/
    );
    expect(await stored("SELECT sql FROM sqlite_master WHERE name = 'v'")).toEqual([
      { sql: 'CREATE VIEW v AS SELECT a FROM s' }
    ]);
  });

  describe('a table that others point to', () => {
    const definition = async (defaultValue: string): Promise<TableDefinition> => ({
      name: 'p',
      columns: (await adapter.getColumns(database, 'p')).map(c => ({
        ...c,
        originalName: c.name,
        isUnique: false,
        isGenerated: false,
        ...(c.name === 'v' && { defaultValue })
      })),
      indexes: [],
      foreignKeys: []
    });
    const make = (onDelete: string) =>
      exec(`
        DROP TABLE IF EXISTS c;
        DROP TABLE IF EXISTS p;
        CREATE TABLE p (id INTEGER PRIMARY KEY AUTOINCREMENT, v DEFAULT 1);
        CREATE TABLE c (p INTEGER REFERENCES p(id) ${onDelete});
        CREATE TRIGGER pt AFTER INSERT ON p BEGIN SELECT 1; END;
        INSERT INTO p VALUES (1, 'x'), (500, ${BIG});
        INSERT INTO c VALUES (1), (500);
      `);

    it('is rebuilt with its rows, its counter and the rows that point to it', async () => {
      await make('');
      await adapter.editTable(database, 'p', await definition('2'));
      expect(await stored('SELECT id, CAST(v AS TEXT) v, typeof(v) t FROM p')).toEqual([
        { id: 1, v: 'x', t: 'text' },
        { id: 500, v: BIG, t: 'integer' }
      ]);
      expect(await stored('SELECT p FROM c')).toEqual([{ p: 1 }, { p: 500 }]);
      expect(await stored('PRAGMA foreign_key_check')).toEqual([]);
      expect(await stored("SELECT seq FROM sqlite_sequence WHERE name = 'p'")).toEqual([
        { seq: 500 }
      ]);
      expect(await stored("SELECT name FROM sqlite_master WHERE type = 'trigger'")).toEqual([
        { name: 'pt' }
      ]);
      expect((await adapter.getColumns(database, 'p'))[1].defaultValue).toBe('2');
    });

    it('is refused when the rebuild would delete the rows that point to it', async () => {
      await make('ON DELETE CASCADE');
      await expect(adapter.editTable(database, 'p', await definition('2'))).rejects.toThrow(
        /Cannot rebuild/
      );
      expect(await stored('SELECT p FROM c')).toHaveLength(2);
    });
  });
});
