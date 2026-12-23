import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { SQLiteAdapter } from './SQLiteAdapter';
import { toSqliteBindValues } from '@ext/dialect-sqlite/shared/family/sqliteBind';
import { normalizeSqliteValue, normalizeInsertId } from './SQLiteAdapter.query';

describe('SQLiteAdapter — exact BIGINT & safe integers contract', () => {
  let adapter: SQLiteAdapter;
  let tempDbPath: string;

  beforeEach(async () => {
    tempDbPath = path.join(
      os.tmpdir(),
      `darang-sqlite-bigint-${Date.now()}-${Math.random().toString(36).slice(2)}.db`
    );
    adapter = new SQLiteAdapter();
    await adapter.connect(
      {
        id: 'test-sqlite',
        name: 'Test SQLite',
        dialect: 'sqlite',
        host: '',
        port: 0,
        user: '',
        filePath: tempDbPath
      },
      ''
    );
  });

  afterEach(async () => {
    await adapter.disconnect().catch(() => {});
    if (fs.existsSync(tempDbPath)) {
      try {
        fs.unlinkSync(tempDbPath);
      } catch {
        // ignore
      }
    }
  });

  describe('unit helpers', () => {
    it('normalizeSqliteValue converts safe integers to number and unsafe integers to string', () => {
      expect(normalizeSqliteValue(0n)).toBe(0);
      expect(normalizeSqliteValue(7n)).toBe(7);
      expect(normalizeSqliteValue(9007199254740991n)).toBe(9007199254740991);
      expect(normalizeSqliteValue(-9007199254740991n)).toBe(-9007199254740991);

      expect(normalizeSqliteValue(9007199254740992n)).toBe('9007199254740992');
      expect(normalizeSqliteValue(9007199254740993n)).toBe('9007199254740993');
      expect(normalizeSqliteValue(-9007199254740992n)).toBe('-9007199254740992');
      expect(normalizeSqliteValue(-9007199254740993n)).toBe('-9007199254740993');

      expect(normalizeSqliteValue('hello')).toBe('hello');
      expect(normalizeSqliteValue(42)).toBe(42);
      expect(normalizeSqliteValue(null)).toBe(null);
    });

    it('normalizeInsertId handles safe integers, unsafe integers, and 0/null', () => {
      expect(normalizeInsertId(0n)).toBeUndefined();
      expect(normalizeInsertId(0)).toBeUndefined();
      expect(normalizeInsertId(1n)).toBe(1);
      expect(normalizeInsertId(1)).toBe(1);
      expect(normalizeInsertId(9007199254740991n)).toBe(9007199254740991);
      expect(normalizeInsertId(9007199254740992n)).toBe('9007199254740992');
      expect(normalizeInsertId(9007199254740993n)).toBe('9007199254740993');
      expect(normalizeInsertId(null)).toBeUndefined();
    });

    it('toSqliteBindValues converts booleans to 0/1 and preserves strings, numbers and bigints', () => {
      const bound = toSqliteBindValues([
        true,
        false,
        '9007199254740993',
        123,
        9007199254740993n,
        null
      ]);
      expect(bound).toEqual([1, 0, '9007199254740993', 123, 9007199254740993n, null]);
    });
  });

  describe('query read-back contract', () => {
    it('returns numbers for values within MAX_SAFE_INTEGER and digit strings above it', async () => {
      await adapter.query(`
        CREATE TABLE t_big (
          id INTEGER PRIMARY KEY,
          label TEXT
        )
      `);

      // Insert small, boundary, and unsafe numbers
      await adapter.query('INSERT INTO t_big (id, label) VALUES (?, ?)', [7, 'small']);
      await adapter.query('INSERT INTO t_big (id, label) VALUES (?, ?)', [
        '9007199254740991',
        'max_safe'
      ]);
      await adapter.query('INSERT INTO t_big (id, label) VALUES (?, ?)', [
        '9007199254740992',
        'unsafe_1'
      ]);
      await adapter.query('INSERT INTO t_big (id, label) VALUES (?, ?)', [
        '9007199254740993',
        'unsafe_2'
      ]);
      await adapter.query('INSERT INTO t_big (id, label) VALUES (?, ?)', [
        '9007199254740994',
        'unsafe_3'
      ]);

      const res = await adapter.query<{ id: number | string; label: string }>(
        'SELECT id, label FROM t_big ORDER BY id ASC'
      );

      expect(res.rows).toHaveLength(5);
      expect(res.rows[0]).toEqual({ id: 7, label: 'small' });
      expect(typeof res.rows[0].id).toBe('number');

      expect(res.rows[1]).toEqual({ id: 9007199254740991, label: 'max_safe' });
      expect(typeof res.rows[1].id).toBe('number');

      expect(res.rows[2]).toEqual({ id: '9007199254740992', label: 'unsafe_1' });
      expect(typeof res.rows[2].id).toBe('string');

      expect(res.rows[3]).toEqual({ id: '9007199254740993', label: 'unsafe_2' });
      expect(typeof res.rows[3].id).toBe('string');

      expect(res.rows[4]).toEqual({ id: '9007199254740994', label: 'unsafe_3' });
      expect(typeof res.rows[4].id).toBe('string');
    });

    it('returns digit string for negative unsafe integers', async () => {
      await adapter.query('CREATE TABLE t_neg (val INTEGER)');
      await adapter.query('INSERT INTO t_neg (val) VALUES (?)', ['-9007199254740993']);

      const res = await adapter.query<{ val: number | string }>('SELECT val FROM t_neg');
      expect(res.rows[0].val).toBe('-9007199254740993');
      expect(typeof res.rows[0].val).toBe('string');
    });

    it('supports streaming with onRowBatch normalizing big integers', async () => {
      await adapter.query('CREATE TABLE t_stream (id INTEGER)');
      await adapter.query('INSERT INTO t_stream VALUES (1), (9007199254740993)');

      const batches: Array<Array<{ id: number | string }>> = [];
      await adapter.query<{ id: number | string }>(
        'SELECT id FROM t_stream ORDER BY id ASC',
        [],
        undefined,
        batch => batches.push(batch)
      );

      const flat = batches.flat();
      expect(flat[0].id).toBe(1);
      expect(typeof flat[0].id).toBe('number');
      expect(flat[1].id).toBe('9007199254740993');
      expect(typeof flat[1].id).toBe('string');
    });

    it('supports RETURNING statement with safe and unsafe integers', async () => {
      await adapter.query('CREATE TABLE t_ret (id INTEGER PRIMARY KEY, note TEXT)');

      const ret1 = await adapter.query<{ id: number | string; note: string }>(
        'INSERT INTO t_ret (id, note) VALUES (?, ?) RETURNING id, note',
        [42, 'safe']
      );
      expect(ret1.rows[0]).toEqual({ id: 42, note: 'safe' });
      expect(typeof ret1.rows[0].id).toBe('number');

      const ret2 = await adapter.query<{ id: number | string; note: string }>(
        'INSERT INTO t_ret (id, note) VALUES (?, ?) RETURNING id, note',
        ['9007199254740993', 'unsafe']
      );
      expect(ret2.rows[0]).toEqual({ id: '9007199254740993', note: 'unsafe' });
      expect(typeof ret2.rows[0].id).toBe('string');
    });
  });

  describe('DML & exact WHERE matching', () => {
    it('UPDATE WHERE pk = <digit string> touches exactly one neighbouring row', async () => {
      await adapter.query('CREATE TABLE t_match (id INTEGER PRIMARY KEY, val TEXT)');
      await adapter.query('INSERT INTO t_match VALUES (?, ?)', ['9007199254740993', 'a']);
      await adapter.query('INSERT INTO t_match VALUES (?, ?)', ['9007199254740994', 'b']);

      const updateRes = await adapter.updateRow(
        'main',
        't_match',
        { id: '9007199254740993' },
        { val: 'updated_a' }
      );
      expect(updateRes.affectedRows).toBe(1);

      const rows = (
        await adapter.query<{ id: string; val: string }>(
          'SELECT id, val FROM t_match ORDER BY id ASC'
        )
      ).rows;
      expect(rows).toEqual([
        { id: '9007199254740993', val: 'updated_a' },
        { id: '9007199254740994', val: 'b' }
      ]);
    });

    it('DELETE WHERE pk = <digit string> deletes only target row', async () => {
      await adapter.query('CREATE TABLE t_del (id INTEGER PRIMARY KEY, val TEXT)');
      await adapter.query('INSERT INTO t_del VALUES (?, ?)', ['9007199254740993', 'a']);
      await adapter.query('INSERT INTO t_del VALUES (?, ?)', ['9007199254740994', 'b']);

      const delRes = await adapter.deleteRow('main', 't_del', { id: '9007199254740993' });
      expect(delRes.affectedRows).toBe(1);

      const rows = (await adapter.query<{ id: string; val: string }>('SELECT id, val FROM t_del'))
        .rows;
      expect(rows).toEqual([{ id: '9007199254740994', val: 'b' }]);
    });

    it('insertRow returns insertId as number for safe integer and digit string above 2^53', async () => {
      await adapter.query('CREATE TABLE t_ins (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT)');

      const ins1 = await adapter.insertRow('main', 't_ins', { name: 'first' });
      expect(ins1.affectedRows).toBe(1);
      expect(ins1.insertId).toBe(1);
      expect(typeof ins1.insertId).toBe('number');

      // Insert explicit rowid above 2^53
      const ins2 = await adapter.insertRow('main', 't_ins', {
        id: '9007199254740993',
        name: 'big'
      });
      expect(ins2.affectedRows).toBe(1);
      expect(ins2.insertId).toBe('9007199254740993');
      expect(typeof ins2.insertId).toBe('string');
    });

    it('insertId on query() returns digit string when lastInsertRowid is above 2^53', async () => {
      await adapter.query('CREATE TABLE t_ins_q (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT)');
      const res = await adapter.query(
        "INSERT INTO t_ins_q (id, name) VALUES ('9007199254740993', 'big')"
      );
      expect(res.affectedRows).toBe(1);
      expect(res.insertId).toBe('9007199254740993');
      expect(typeof res.insertId).toBe('string');
    });

    it('stores exact integer affinity when binding digit string to an INTEGER column', async () => {
      await adapter.query('CREATE TABLE t_affinity (id INTEGER, typeof_id TEXT)');
      await adapter.query('INSERT INTO t_affinity (id) VALUES (?)', ['9007199254740993']);
      const check = await adapter.query<{ id: string; typ: string }>(
        'SELECT id, typeof(id) AS typ FROM t_affinity'
      );
      expect(check.rows[0].typ).toBe('integer');
      expect(check.rows[0].id).toBe('9007199254740993');
    });
  });
});
