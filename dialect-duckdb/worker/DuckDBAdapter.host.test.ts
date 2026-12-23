// Runs against a real DuckDB in a temp directory (no server needed), so it runs in CI like the SQLite suite.
// Every expectation here was first observed against DuckDB 2.0.0.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnSync } from 'child_process';
import type { ConnectionConfig } from '@shared/types/connection.types';
import type { DuckdbOptions } from '@ext/dialect-duckdb/shared';
import type { NativeImportRequest } from '@shared/types/import.types';
import { DuckDBAdapter } from './DuckDBAdapter';

let dir: string;
const adapters: DuckDBAdapter[] = [];

function config(filePath: string, duckdbOptions?: DuckdbOptions): ConnectionConfig {
  return {
    id: 'c',
    name: 'c',
    dialect: 'duckdb',
    host: '',
    port: 0,
    user: '',
    filePath,
    duckdbOptions
  };
}

async function open(filePath: string, options?: DuckdbOptions): Promise<DuckDBAdapter> {
  const adapter = new DuckDBAdapter();
  adapters.push(adapter);
  await adapter.connect(config(filePath, options), '');
  return adapter;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'darang-duckdb-'));
});

afterEach(async () => {
  for (const a of adapters.splice(0)) await a.disconnect();
  rmSync(dir, { recursive: true, force: true });
});

describe('connect', () => {
  it('opens a new file, names the catalog after it, and reports the engine version', async () => {
    const db = await open(join(dir, 'sales.duckdb'));
    expect(db.dbName).toBe('sales');
    expect(await db.getVersion()).toMatch(/^DuckDB v2\./);
    expect(await db.ping()).toBe(true);
    expect(await db.getDatabases()).toEqual(['sales']);
  });

  it('opens :memory:', async () => {
    const db = await open(':memory:');
    expect(db.dbName).toBe('memory');
    const res = await db.query('SELECT 1 AS one');
    expect(res.rows).toEqual([{ one: 1 }]);
  });

  it('runs in UTC and does not let the engine install extensions unless asked', async () => {
    const db = await open(':memory:');
    const [row] = (
      await db.query<{ tz: string; ai: boolean; community: boolean }>(
        `SELECT current_setting('TimeZone') AS tz, current_setting('autoinstall_known_extensions') AS ai,
                current_setting('allow_community_extensions') AS community`
      )
    ).rows;
    expect(row).toEqual({ tz: 'UTC', ai: false, community: false });

    const open2 = await open(':memory:', { allowExtensionInstall: true });
    const [row2] = (
      await open2.query<{ ai: boolean }>(
        `SELECT current_setting('autoinstall_known_extensions') AS ai`
      )
    ).rows;
    expect(row2.ai).toBe(true);
  });

  it('refuses a second open on the same adapter', async () => {
    const db = await open(':memory:');
    await expect(db.connect(config(':memory:'), '')).rejects.toThrow(/already has a database open/);
  });

  it('can reconnect after disconnect, and disconnect is idempotent', async () => {
    const db = await open(join(dir, 'a.duckdb'));
    await db.disconnect();
    await db.disconnect();
    await db.connect(config(join(dir, 'a.duckdb')), '');
    expect(await db.ping()).toBe(true);
  });

  it('reports a method called before connect with a stable code', async () => {
    const db = new DuckDBAdapter();
    await expect(db.query('SELECT 1')).rejects.toMatchObject({ code: 'DUCKDB_NOT_CONNECTED' });
  });
});

describe('connect errors', () => {
  it('says a text file and an empty file are not DuckDB databases', async () => {
    writeFileSync(join(dir, 'g.duckdb'), 'not a database '.repeat(300));
    writeFileSync(join(dir, 'e.duckdb'), '');
    for (const name of ['g.duckdb', 'e.duckdb']) {
      const db = new DuckDBAdapter();
      await expect(db.connect(config(join(dir, name)), '')).rejects.toMatchObject({
        code: 'DUCKDB_NOT_A_DATABASE'
      });
    }
  });

  it('does not create a file when "file must exist" is on, nor when read-only', async () => {
    const db = new DuckDBAdapter();
    await expect(
      db.connect(config(join(dir, 'nope.duckdb'), { fileMustExist: true }), '')
    ).rejects.toMatchObject({ code: 'DUCKDB_NOT_FOUND' });
    await expect(
      db.connect(config(join(dir, 'nope.duckdb'), { readOnly: true }), '')
    ).rejects.toMatchObject({ code: 'DUCKDB_NOT_FOUND' });
    expect(() => readFileSync(join(dir, 'nope.duckdb'))).toThrow();
  });

  it('reports a file another process holds open for writing as DUCKDB_LOCKED', async () => {
    const file = join(dir, 'locked.duckdb');
    const db = await open(file);
    await db.query('CREATE TABLE t(a INT)');
    const child = (options: string) =>
      spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import { DuckDBInstance } from '@duckdb/node-api';
           try { await DuckDBInstance.create(${JSON.stringify(file)}, ${options}); console.log('OPENED'); }
           catch (e) { console.log('ERR ' + e.message); }`
        ],
        { cwd: process.cwd(), encoding: 'utf8' }
      );
    // Both a writer and a reader are shut out while one process holds the write lock.
    for (const options of ['{}', '{ access_mode: "READ_ONLY" }']) {
      expect(child(options).stdout).toMatch(/Could not set lock on file/);
    }
    await db.disconnect();
    expect(child('{ access_mode: "READ_ONLY" }').stdout).toMatch(/OPENED/);
  });

  it('writes the requested storage format into a new file only', async () => {
    const version = (file: string) => readFileSync(file).readBigUInt64LE(12);
    const compat = join(dir, 'compat.duckdb');
    const db = await open(compat, { storageVersion: 'v1.4.0' });
    await db.query('CREATE TABLE t(a INT)');
    await db.disconnect();
    expect(version(compat)).toBe(67n);

    const latest = join(dir, 'latest.duckdb');
    const db2 = await open(latest);
    await db2.query('CREATE TABLE t(a INT)');
    await db2.disconnect();
    expect(version(latest)).toBe(999n);

    // An existing file keeps its format whatever the option says.
    const db3 = await open(compat, { storageVersion: 'v1.0.0' });
    await db3.query('INSERT INTO t VALUES (1)');
    await db3.disconnect();
    expect(version(compat)).toBe(67n);
  });
});

describe('query values', () => {
  it('delivers integers as numbers inside ±(2^53−1) and as digit strings outside', async () => {
    const db = await open(':memory:');
    const [row] = (
      await db.query(
        `SELECT 1::BIGINT AS small, 9007199254740991::BIGINT AS edge, 9007199254740992::BIGINT AS over,
                -9007199254740991::BIGINT AS neg_edge, -9007199254740992::BIGINT AS neg_over,
                170141183460469231731687303715884105727::HUGEINT AS huge, 5::HUGEINT AS tiny_huge,
                18446744073709551615::UBIGINT AS ubig, 7::UTINYINT AS u8, 3::INTEGER AS i`
      )
    ).rows;
    expect(row).toEqual({
      small: 1,
      edge: 9007199254740991,
      over: '9007199254740992',
      neg_edge: -9007199254740991,
      neg_over: '-9007199254740992',
      huge: '170141183460469231731687303715884105727',
      tiny_huge: 5,
      ubig: '18446744073709551615',
      u8: 7,
      i: 3
    });
  });

  it('keeps DECIMAL, dates, times, UUID and ENUM as exact text', async () => {
    const db = await open(':memory:');
    const [row] = (
      await db.query(
        `SELECT 12345678901234567890.1234567891::DECIMAL(38,10) AS dec, DATE '2024-02-29' AS d,
                TIMESTAMP '2024-02-29 12:34:56.123456' AS ts, TIMESTAMP_NS '2024-02-29 12:34:56.123456789' AS tsns,
                TIMESTAMPTZ '2024-02-29 12:34:56+02' AS tz, TIME '01:02:03.456' AS t,
                UUID '550e8400-e29b-41d4-a716-446655440000' AS u, 'a'::ENUM('a','b') AS e, 1.5::FLOAT AS f`
      )
    ).rows;
    expect(row).toEqual({
      dec: '12345678901234567890.1234567891',
      d: '2024-02-29',
      ts: '2024-02-29 12:34:56.123456',
      tsns: '2024-02-29 12:34:56.123456789',
      // Session time zone is UTC, so +02:00 is rendered as 10:34:56+00.
      tz: '2024-02-29 10:34:56+00',
      t: '01:02:03.456',
      u: '550e8400-e29b-41d4-a716-446655440000',
      e: 'a',
      f: 1.5
    });
  });

  it('delivers a BLOB column as the exact bytes, including a backslash', async () => {
    const db = await open(':memory:');
    const [row] = (await db.query(`SELECT '\\x00\\x5C\\x41\\xFF'::BLOB AS b, ''::BLOB AS empty`))
      .rows as Array<{
      b: Buffer;
      empty: Buffer;
    }>;
    expect(Buffer.isBuffer(row.b)).toBe(true);
    expect([...row.b]).toEqual([0x00, 0x5c, 0x41, 0xff]);
    expect(row.empty.length).toBe(0);
  });

  it('renders an interval as DuckDB prints it', async () => {
    const db = await open(':memory:');
    const [row] = (
      await db.query(
        `SELECT INTERVAL '1 year 2 days 3 hours' AS a, INTERVAL '-90 minutes' AS b, INTERVAL '0 seconds' AS c,
                INTERVAL '1.5 seconds' AS d`
      )
    ).rows;
    expect(row).toEqual({
      a: '1 year 2 days 03:00:00',
      b: '-01:30:00',
      c: '00:00:00',
      d: '00:00:01.5'
    });
  });

  it('delivers nested values as JSON with integers normalised at every depth', async () => {
    const db = await open(':memory:');
    const [row] = (
      await db.query(
        `SELECT [1::BIGINT, 9007199254740993::BIGINT] AS l, {'a': 1::BIGINT, 'b': [2::HUGEINT]} AS s,
                MAP {'k': 1::BIGINT} AS m, NULL AS n, [NULL, 1] AS withnull`
      )
    ).rows;
    expect(row).toEqual({
      l: [1, '9007199254740993'],
      s: { a: 1, b: [2] },
      m: [{ key: 'k', value: 1 }],
      n: null,
      withnull: [null, 1]
    });
  });

  it('describes columns: exact type names, JSON alias, temporal kinds, de-duplicated names', async () => {
    const db = await open(':memory:');
    const res = await db.query(
      `SELECT 1 AS a, 2 AS a, '{}'::JSON AS j, 1.5::DECIMAL(10,2) AS d, DATE '2024-01-01' AS dt,
              TIMESTAMP '2024-01-01 00:00:00' AS ts, TIMESTAMPTZ '2024-01-01 00:00:00+00' AS tz, TIME '01:00:00' AS tm,
              [1] AS l`
    );
    const f = Object.fromEntries(res.fields.map(x => [x.name, x]));
    expect(res.fields.map(x => x.name)).toEqual([
      'a',
      'a:1',
      'j',
      'd',
      'dt',
      'ts',
      'tz',
      'tm',
      'l'
    ]);
    expect(f.j.type).toBe('JSON');
    expect(f.d.type).toBe('DECIMAL(10,2)');
    expect(f.l.type).toBe('INTEGER[]');
    expect([f.dt.temporal, f.ts.temporal, f.tz.temporal, f.tm.temporal]).toEqual([
      'date',
      'wallclock',
      'instant',
      'time'
    ]);
    expect(f.a.temporal).toBeUndefined();
  });
});

describe('query execution', () => {
  it('runs a script, returns the last result, and sums affected rows', async () => {
    const db = await open(':memory:');
    const res = await db.query(
      `CREATE TABLE t(a INT); INSERT INTO t VALUES (1),(2),(3); UPDATE t SET a = a + 1 WHERE a > 1; SELECT * FROM t ORDER BY a;`
    );
    expect(res.rows).toEqual([{ a: 1 }, { a: 3 }, { a: 4 }]);
    expect(res.affectedRows).toBe(5);
  });

  it('reports the affected row count of a plain INSERT and no rows', async () => {
    const db = await open(':memory:');
    await db.query('CREATE TABLE t(a INT)');
    const res = await db.query('INSERT INTO t VALUES (1),(2)');
    expect(res.affectedRows).toBe(2);
    expect(res.rows).toEqual([]);
    expect(res.fields).toEqual([]);
  });

  it('returns rows from INSERT ... RETURNING', async () => {
    const db = await open(':memory:');
    await db.query('CREATE TABLE t(a INT, b VARCHAR)');
    const res = await db.query(`INSERT INTO t VALUES (1, 'x') RETURNING *`);
    expect(res.rows).toEqual([{ a: 1, b: 'x' }]);
  });

  it('ignores a trailing comment and returns nothing for comment-only SQL', async () => {
    const db = await open(':memory:');
    expect((await db.query('SELECT 1 AS x; -- done')).rows).toEqual([{ x: 1 }]);
    const empty = await db.query('-- nothing here\n/* or here */');
    expect(empty.rows).toEqual([]);
    expect(empty.fields).toEqual([]);
  });

  it('binds ? parameters across statements, sliced per statement', async () => {
    const db = await open(':memory:');
    await db.query('CREATE TABLE t(a INT, b VARCHAR)');
    const res = await db.query(`INSERT INTO t VALUES (?, ?); SELECT a, b FROM t WHERE a = ?`, [
      7,
      'seven',
      7
    ]);
    expect(res.rows).toEqual([{ a: 7, b: 'seven' }]);
  });

  it('binds numbers, strings, booleans, null, bigint, bytes, dates and objects', async () => {
    const db = await open(':memory:');
    const res = await db.query<Record<string, unknown>>(
      `SELECT ?::INTEGER AS i, ?::BIGINT AS big, ?::DOUBLE AS d, ?::VARCHAR AS s, ?::BOOLEAN AS b, ? AS n,
              ?::BLOB AS bl, ?::TIMESTAMP AS ts, ?::VARCHAR AS o`,
      [
        5,
        3000000000,
        4.5,
        'x',
        true,
        null,
        Buffer.from([1, 2, 255]),
        new Date('2024-01-02T03:04:05Z'),
        { a: 1 }
      ]
    );
    const row = res.rows[0];
    expect(row).toMatchObject({ i: 5, big: 3000000000, d: 4.5, s: 'x', b: true, n: null });
    expect([...(row.bl as Buffer)]).toEqual([1, 2, 255]);
    expect(row.ts).toBe('2024-01-02 03:04:05');
    expect(row.o).toBe('{"a":1}');
  });

  it('streams rows in batches and announces the columns first', async () => {
    const db = await open(':memory:');
    const events: string[] = [];
    const sizes: number[] = [];
    const res = await db.query<{ i: number }>(
      'SELECT i FROM range(5000) t(i)',
      [],
      undefined,
      rows => {
        events.push('rows');
        sizes.push(rows.length);
      },
      fields => events.push(`fields:${fields.map(f => f.name).join(',')}`)
    );
    expect(events[0]).toBe('fields:i');
    expect(sizes).toEqual([2048, 2048, 904]);
    expect(res.rows).toEqual([]);
    expect(res.rowCount).toBe(5000);
  });

  it('caps at maxRows, stops reading, and says it truncated', async () => {
    const db = await open(':memory:');
    const capped = await db.query(
      'SELECT i FROM range(100000) t(i)',
      [],
      undefined,
      undefined,
      undefined,
      'sql',
      undefined,
      { maxRows: 10 }
    );
    expect(capped.rows).toHaveLength(10);
    expect(capped.truncated).toBe(true);

    const exact = await db.query(
      'SELECT i FROM range(10) t(i)',
      [],
      undefined,
      undefined,
      undefined,
      'sql',
      undefined,
      { maxRows: 10 }
    );
    expect(exact.rows).toHaveLength(10);
    expect(exact.truncated).toBeUndefined();

    // A cap that lands on a chunk boundary with more rows behind it is still a truncation.
    const boundary = await db.query(
      'SELECT i FROM range(5000) t(i)',
      [],
      undefined,
      undefined,
      undefined,
      'sql',
      undefined,
      { maxRows: 2048 }
    );
    expect(boundary.rows).toHaveLength(2048);
    expect(boundary.truncated).toBe(true);

    const zero = await db.query('SELECT 1', [], undefined, undefined, undefined, 'sql', undefined, {
      maxRows: 0
    });
    expect(zero.rows).toEqual([]);
    expect(zero.truncated).toBe(true);
  });

  it('keeps a session across queries: temp tables and SET live on the user connection', async () => {
    const db = await open(':memory:');
    await db.query('CREATE TEMP TABLE scratch(a INT); INSERT INTO scratch VALUES (1)');
    expect((await db.query('SELECT * FROM scratch')).rows).toEqual([{ a: 1 }]);
  });
});

describe('errors from query', () => {
  it('carries a code per DuckDB error category', async () => {
    const db = await open(':memory:');
    await db.query('CREATE TABLE t(a INT)');
    const cases: Array<[string, string]> = [
      ['selec 1', 'DUCKDB_PARSER'],
      ['SELECT * FROM nope', 'DUCKDB_CATALOG'],
      ['INSERT INTO t VALUES (1, 2, 3)', 'DUCKDB_BINDER'],
      [`SELECT CAST('x' AS INT)`, 'DUCKDB_CONVERSION']
    ];
    for (const [sql, code] of cases) {
      await expect(db.query(sql)).rejects.toMatchObject({ code });
    }
  });

  it('keeps the connection usable after an error', async () => {
    const db = await open(':memory:');
    await expect(db.query('selec 1')).rejects.toBeDefined();
    expect((await db.query('SELECT 2 AS x')).rows).toEqual([{ x: 2 }]);
  });
});

describe('cancel', () => {
  const LONG = 'SELECT count(*) FROM range(100000000000) a, range(1000) b';

  it('cancelQuery stops the one running query with ECANCEL and leaves the connection usable', async () => {
    const db = await open(':memory:');
    const running = db.query(LONG, [], undefined, undefined, undefined, 'sql', undefined, {
      queryId: 'q1'
    });
    const assertion = expect(running).rejects.toMatchObject({ code: 'ECANCEL' });
    await new Promise(r => setTimeout(r, 300));
    expect(await db.cancelQuery('q1')).toBe(true);
    await assertion;
    expect(db.running.size).toBe(0);
    expect((await db.query('SELECT 42 AS x')).rows).toEqual([{ x: 42 }]);
  });

  it('answers false for an id that is unknown or already finished', async () => {
    const db = await open(':memory:');
    expect(await db.cancelQuery('nope')).toBe(false);
    await db.query('SELECT 1', [], undefined, undefined, undefined, 'sql', undefined, {
      queryId: 'done'
    });
    expect(await db.cancelQuery('done')).toBe(false);
  });

  it('terminate stops everything that is running', async () => {
    const db = await open(':memory:');
    const running = db.query(LONG, [], undefined, undefined, undefined, 'sql', undefined, {
      queryId: 'q2'
    });
    const assertion = expect(running).rejects.toMatchObject({ code: 'ECANCEL' });
    await new Promise(r => setTimeout(r, 300));
    await db.terminate();
    await assertion;
  });
});

describe('transactions and isolated runs', () => {
  it('rolls back and commits on the user connection', async () => {
    const db = await open(':memory:');
    await db.query('CREATE TABLE t(a INT)');
    await db.beginTransaction();
    await db.query('INSERT INTO t VALUES (1)');
    expect((await db.query('SELECT count(*) AS n FROM t')).rows).toEqual([{ n: 1 }]);
    await db.rollback();
    expect((await db.query('SELECT count(*) AS n FROM t')).rows).toEqual([{ n: 0 }]);

    await db.beginTransaction();
    await db.query('INSERT INTO t VALUES (2)');
    await db.commit();
    expect((await db.query('SELECT count(*) AS n FROM t')).rows).toEqual([{ n: 1 }]);
    await db.rollback(); // nothing open: must not throw
  });

  it("a background run does not see the user connection's uncommitted work", async () => {
    const db = await open(join(dir, 'tx.duckdb'));
    await db.query('CREATE TABLE t(a INT)');
    await db.beginTransaction();
    await db.query('INSERT INTO t VALUES (1)');
    const seen = await db.query(
      'SELECT count(*) AS n FROM t',
      [],
      undefined,
      undefined,
      undefined,
      'sql',
      undefined,
      { background: true }
    );
    expect(seen.rows).toEqual([{ n: 0 }]);
    await db.rollback();
  });

  it('a read-only run refuses database writes but still reads', async () => {
    const db = await open(join(dir, 'ro.duckdb'));
    await db.query('CREATE TABLE t(a INT); INSERT INTO t VALUES (1)');
    const ro = { readOnly: true };
    const read = await db.query(
      'SELECT * FROM t',
      [],
      undefined,
      undefined,
      undefined,
      'sql',
      undefined,
      ro
    );
    expect(read.rows).toEqual([{ a: 1 }]);
    for (const sql of [
      'INSERT INTO t VALUES (2)',
      'DELETE FROM t',
      'CREATE TABLE z(a INT)',
      'DROP TABLE t'
    ]) {
      await expect(
        db.query(sql, [], undefined, undefined, undefined, 'sql', undefined, ro)
      ).rejects.toMatchObject({ code: 'DUCKDB_TRANSACTION_CONTEXT' });
    }
    expect((await db.query('SELECT count(*) AS n FROM t')).rows).toEqual([{ n: 1 }]);
  });

  it('a read-only run refuses file writes and file reads at the engine guard', async () => {
    const db = await open(join(dir, 'leak.duckdb'));
    await db.query('CREATE TABLE t(a INT); INSERT INTO t VALUES (7)');
    const ro = { readOnly: true };
    const out = join(dir, 'out.csv').replace(/\\/g, '/');
    const run = (sql: string) =>
      db.query(sql, [], undefined, undefined, undefined, 'sql', undefined, ro);
    await expect(run(`COPY t TO '${out}' (HEADER)`)).rejects.toMatchObject({
      code: 'DUCKDB_TRANSACTION_CONTEXT'
    });
    expect(existsSync(out)).toBe(false);
    await expect(run(`SELECT a FROM read_csv('${out}')`)).rejects.toMatchObject({
      code: 'DUCKDB_TRANSACTION_CONTEXT'
    });
  });

  it('user-supplied query cannot opt out of read-only guard with forged options', async () => {
    const db = await open(join(dir, 'forged.duckdb'));
    await db.query('CREATE TABLE t(a INT); INSERT INTO t VALUES (42)');
    const out = join(dir, 'forged_out.csv').replace(/\\/g, '/');
    const forgedOpts = {
      readOnly: true,
      trusted: true,
      bypassReadOnlyGuard: true,
      __internalTrustedExport: true,
      isExport: true
    };
    await expect(
      db.query(
        `COPY t TO '${out}' (HEADER)`,
        [],
        undefined,
        undefined,
        undefined,
        'sql',
        undefined,
        forgedOpts
      )
    ).rejects.toMatchObject({
      code: 'DUCKDB_TRANSACTION_CONTEXT'
    });
    expect(existsSync(out)).toBe(false);
  });
});

describe('USE and attached databases', () => {
  it('runs an unqualified query in the catalog and schema it is asked for', async () => {
    const db = await open(join(dir, 'main.duckdb'));
    await db.query(
      `ATTACH '${join(dir, 'other.duckdb')}' AS other; CREATE SCHEMA other.s9; CREATE TABLE other.s9.t(x INT); INSERT INTO other.s9.t VALUES (9)`
    );
    const viaCompound = await db.query('SELECT x FROM t', [], 'other::s9');
    expect(viaCompound.rows).toEqual([{ x: 9 }]);
    // Switching away and back applies USE again; a user-typed USE does not leave a stale cache.
    await db.query('CREATE TABLE t(x INT); INSERT INTO t VALUES (1)', [], 'main');
    expect((await db.query('SELECT x FROM t', [], 'main')).rows).toEqual([{ x: 1 }]);
    await db.query('USE other.s9');
    expect((await db.query('SELECT x FROM t', [], 'main')).rows).toEqual([{ x: 1 }]);
  });

  it("lists attached databases after the connection's own", async () => {
    const db = await open(join(dir, 'zeta.duckdb'));
    await db.query(`ATTACH '${join(dir, 'alpha.duckdb')}' AS alpha`);
    expect(await db.getDatabases()).toEqual(['zeta', 'alpha']);
  });
});

describe('schema introspection', () => {
  async function seeded(): Promise<DuckDBAdapter> {
    const db = await open(join(dir, 'shop.duckdb'));
    await db.query(`
      CREATE SCHEMA s1;
      CREATE SEQUENCE s1.sq;
      CREATE TABLE s1.p(
        id INTEGER PRIMARY KEY,
        name VARCHAR NOT NULL DEFAULT 'x',
        code VARCHAR UNIQUE,
        n INTEGER CHECK (n > 0),
        g INTEGER GENERATED ALWAYS AS (n * 2),
        seq BIGINT DEFAULT nextval('s1.sq')
      );
      CREATE TABLE s1.ch(id INTEGER, pid INTEGER REFERENCES s1.p(id), PRIMARY KEY (id));
      CREATE TABLE c2(a INT, b INT, PRIMARY KEY (a, b));
      CREATE INDEX ix ON s1.p(name);
      CREATE INDEX ix_expr ON s1.p(lower(name), n);
      CREATE VIEW s1.vw AS SELECT id, name FROM s1.p;
      COMMENT ON TABLE s1.p IS 'products';
      COMMENT ON COLUMN s1.p.name IS 'display name';
    `);
    return db;
  }

  it('lists schemas without the system ones unless asked', async () => {
    const db = await seeded();
    expect(await db.getSchemas('shop')).toEqual(['main', 's1']);
    const all = await db.getSchemas('shop', true);
    expect(all).toEqual(expect.arrayContaining(['main', 's1']));
  });

  it('lists tables and views of one schema, with comment and estimated rows', async () => {
    const db = await seeded();
    const tables = await db.getTables('shop', 's1');
    expect(tables.map(t => [t.name, t.type])).toEqual([
      ['ch', 'table'],
      ['p', 'table'],
      ['vw', 'view']
    ]);
    expect(tables.find(t => t.name === 'p')?.comment).toBe('products');
    expect((await db.getTables('shop::s1')).map(t => t.name)).toEqual(['ch', 'p', 'vw']);
    expect((await db.getTables('shop')).map(t => t.name)).toEqual(['c2']);
  });

  it('describes columns: keys, defaults, nextval as auto-increment, generated, comments', async () => {
    const db = await seeded();
    const cols = Object.fromEntries((await db.getColumns('shop', 'p', 's1')).map(c => [c.name, c]));
    expect(cols.id).toMatchObject({ type: 'INTEGER', isPrimaryKey: true, nullable: false });
    expect(cols.name).toMatchObject({
      type: 'VARCHAR',
      nullable: false,
      defaultValue: "'x'",
      comment: 'display name'
    });
    expect(cols.code).toMatchObject({ isUnique: true, isPrimaryKey: false });
    expect(cols.seq).toMatchObject({ isAutoIncrement: true });
    expect(cols.g).toMatchObject({
      isGenerated: true,
      generationType: 'VIRTUAL',
      defaultValue: undefined
    });
    expect(cols.g.generationExpression).toMatch(/n \* 2/);
    expect(cols.n.isAutoIncrement).toBe(false);
  });

  it('describes the columns of a view', async () => {
    const db = await seeded();
    const cols = await db.getColumns('shop', 'vw', 's1');
    expect(cols.map(c => [c.name, c.type])).toEqual([
      ['id', 'INTEGER'],
      ['name', 'VARCHAR']
    ]);
  });

  it('reads composite and single primary keys in order', async () => {
    const db = await seeded();
    expect(await db.getPrimaryKeys('shop', 'c2')).toEqual(['a', 'b']);
    expect(await db.getPrimaryKeys('shop', 'p', 's1')).toEqual(['id']);
    expect(await db.getPrimaryKeys('shop', 'nope', 's1')).toEqual([]);
  });

  it('lists indexes: primary key, unique constraint and CREATE INDEX with expressions', async () => {
    const db = await seeded();
    const idx = await db.getIndexes('shop', 'p', 's1');
    const by = Object.fromEntries(idx.map(i => [i.name, i]));
    expect(idx.find(i => i.origin === 'pk')).toMatchObject({ columns: ['id'], unique: true });
    expect(idx.find(i => i.origin === 'u')).toMatchObject({ columns: ['code'], unique: true });
    expect(by.ix).toMatchObject({ columns: ['name'], unique: false, origin: 'c' });
    expect(by.ix_expr).toMatchObject({
      // DuckDB stores the expression in its own normal form.
      columns: ['(lower("name"))', 'n'],
      expressions: [true, false]
    });
  });

  it('reads foreign keys with the referenced schema from the constraint text', async () => {
    const db = await seeded();
    expect(await db.getForeignKeys('shop', 'ch', 's1')).toEqual([
      expect.objectContaining({
        column: 'pid',
        referencedTable: 'p',
        referencedColumn: 'id',
        referencedSchema: 's1',
        onDelete: 'NO ACTION',
        onUpdate: 'NO ACTION'
      })
    ]);
    expect(await db.getForeignKeys('shop', 'p', 's1')).toEqual([]);
  });

  it('reads check constraints and the body of a view', async () => {
    const db = await seeded();
    const checks = await db.getCheckConstraints('shop', 'p', 's1');
    expect(checks).toHaveLength(1);
    expect(checks[0].expression).toMatch(/n > 0/);
    expect(checks[0].enforced).toBe(true);
    expect(await db.getView('shop', 'vw', 's1')).toEqual({
      name: 'vw',
      body: 'SELECT id, "name" FROM s1.p'
    });
    await expect(db.getView('shop', 'missing', 's1')).rejects.toMatchObject({
      code: 'DUCKDB_CATALOG'
    });
  });

  it('lists collations', async () => {
    const db = await seeded();
    expect((await db.getCollations()).length).toBeGreaterThan(0);
  });
});

describe('not supported', () => {
  it('has no triggers or events, and refuses creating a database', async () => {
    const db = await open(':memory:');
    expect(await db.getTriggers('memory')).toEqual([]);
    expect(await db.getEvents('memory')).toEqual([]);
    await expect(db.getTrigger('memory', 't')).rejects.toMatchObject({
      code: 'DUCKDB_UNSUPPORTED'
    });
    await expect(db.createDatabase('x')).rejects.toMatchObject({ code: 'DUCKDB_UNSUPPORTED' });
    expect(db.quoteIdentifier('a"b')).toBe('"a""b"');
  });
});

describe('overlapping calls on one connection', () => {
  it('queues two queries instead of failing the second', async () => {
    const db = await open(':memory:');
    const [a, b, c] = await Promise.all([
      db.query<{ n: number }>('SELECT count(*) AS n FROM range(2000000)'),
      db.query<{ x: number }>('SELECT 2 AS x'),
      db.query<{ y: number }>('SELECT 3 AS y')
    ]);
    expect(a.rows).toEqual([{ n: 2000000 }]);
    expect(b.rows).toEqual([{ x: 2 }]);
    expect(c.rows).toEqual([{ y: 3 }]);
  });

  it('runs catalog reads and a long query side by side, because they use different connections', async () => {
    const db = await open(':memory:');
    await db.query('CREATE TABLE t(a INT)');
    const running = db.query(
      'SELECT count(*) FROM range(100000000000) a, range(1000) b',
      [],
      undefined,
      undefined,
      undefined,
      'sql',
      undefined,
      { queryId: 'long' }
    );
    const tables = await db.getTables('memory', 'main');
    expect(tables.map(t => t.name)).toEqual(['t']);
    await db.cancelQuery('long');
    await expect(running).rejects.toMatchObject({ code: 'ECANCEL' });
  });

  it('a query cancelled while it is still queued never starts', async () => {
    const db = await open(':memory:');
    const first = db.query(
      'SELECT count(*) FROM range(100000000000) a, range(1000) b',
      [],
      undefined,
      undefined,
      undefined,
      'sql',
      undefined,
      { queryId: 'first' }
    );
    await new Promise(r => setTimeout(r, 100));
    const second = db.query(
      'CREATE TABLE should_not_exist(a INT)',
      [],
      undefined,
      undefined,
      undefined,
      'sql',
      undefined,
      { queryId: 'second' }
    );
    const secondFailed = expect(second).rejects.toMatchObject({ code: 'ECANCEL' });
    expect(await db.cancelQuery('second')).toBe(true);
    await db.cancelQuery('first');
    await expect(first).rejects.toMatchObject({ code: 'ECANCEL' });
    await secondFailed;
    const tables = await db.getTables('memory', 'main');
    expect(tables.map(t => t.name)).not.toContain('should_not_exist');
  });
});

describe('view and table DDL from the explorer', () => {
  it('creates, replaces and drops a view by its fully qualified name', async () => {
    const db = await open(join(dir, 'v.duckdb'));
    await db.query('CREATE SCHEMA s1; CREATE TABLE s1.t(a INT); INSERT INTO s1.t VALUES (1),(2)');
    await db.createOrReplaceView('v', { name: 'vw', body: 'SELECT a FROM s1.t;' }, 's1');
    expect((await db.query('SELECT * FROM s1.vw ORDER BY a')).rows).toEqual([{ a: 1 }, { a: 2 }]);
    await db.createOrReplaceView('v', { name: 'vw', body: 'SELECT a * 10 AS a FROM s1.t' }, 's1');
    expect((await db.query('SELECT * FROM s1.vw ORDER BY a')).rows).toEqual([{ a: 10 }, { a: 20 }]);
    expect((await db.getView('v', 'vw', 's1')).body).toMatch(/\(a \* 10\) AS a/);
    await db.dropView('v', 'vw', 's1');
    expect((await db.getTables('v', 's1')).map(t => t.name)).toEqual(['t']);
  });

  it('acts on the object the node stands for even when the session points elsewhere', async () => {
    const db = await open(join(dir, 'w.duckdb'));
    await db.query(
      `ATTACH '${join(dir, 'other.duckdb')}' AS other; CREATE TABLE other.main.t(a INT); CREATE TABLE main.t(a INT)`
    );
    await db.query('USE other');
    await db.dropTable('w', 't');
    expect((await db.getTables('w')).map(t => t.name)).toEqual([]);
    expect((await db.getTables('other')).map(t => t.name)).toEqual(['t']);
  });

  it('quotes names and refuses an empty view body', async () => {
    const db = await open(':memory:');
    await db.query('CREATE TABLE "we ""ird"(a INT)');
    await db.createOrReplaceView('memory', { name: 'a "view"', body: 'SELECT * FROM "we ""ird"' });
    expect((await db.getTables('memory')).map(t => t.name)).toEqual(['a "view"', 'we "ird']);
    await expect(db.createOrReplaceView('memory', { name: 'x', body: '  ;' })).rejects.toThrow(
      /needs a SELECT/
    );
    await db.dropTable('memory', 'we "ird').catch(() => undefined);
  });
});

describe('row edits from the grid', () => {
  async function editability(db: DuckDBAdapter, sql: string, database?: string) {
    const result = await db.query(sql, [], database);
    const context = await db.buildEditabilityContext(result.fields, database, sql);
    return { fields: result.fields, context };
  }

  it('offers editing for a plain SELECT over a table with a key', async () => {
    const db = await open(':memory:');
    await db.query(
      `CREATE SEQUENCE seq; CREATE TABLE t(id INTEGER PRIMARY KEY DEFAULT nextval('seq'), name VARCHAR, n DECIMAL(10,2), g INTEGER GENERATED ALWAYS AS (id * 2) VIRTUAL)`
    );
    await db.query(`INSERT INTO t(name, n) VALUES ('a', 1.5)`);
    const { fields, context } = await editability(db, 'SELECT * FROM t');
    expect(context).toMatchObject({ canEdit: true, canInsert: true, isJoinQuery: false });
    expect(context.tables.t).toMatchObject({
      database: 'memory::main',
      pkColumns: ['id'],
      pkInResult: true
    });
    const byName = Object.fromEntries(fields.map(f => [f.name, f]));
    expect(byName.id).toMatchObject({
      orgTable: 't',
      orgName: 'id',
      isPrimaryKey: true,
      isAutoIncrement: true,
      isEditable: true
    });
    expect(byName.name).toMatchObject({ isEditable: true, hasDefault: false });
    expect(byName.n.type).toBe('DECIMAL(10,2)');
    expect(byName.g).toMatchObject({ isGenerated: true, isEditable: false });
  });

  it('maps aliases back to their columns', async () => {
    const db = await open(':memory:');
    await db.query(
      `CREATE TABLE t(id INTEGER PRIMARY KEY, name VARCHAR); INSERT INTO t VALUES (1,'a')`
    );
    const { fields } = await editability(db, 'SELECT id AS key, name AS label FROM t WHERE id = 1');
    expect(fields.map(f => [f.name, f.orgName, f.isEditable])).toEqual([
      ['key', 'id', true],
      ['label', 'name', true]
    ]);
  });

  it.each([
    ['without its key in the result', 'SELECT name FROM t'],
    ['with a join', 'SELECT t.id, u.id AS uid FROM t JOIN u ON t.id = u.id'],
    ['with an aggregate', 'SELECT id, count(*) FROM t GROUP BY id'],
    ['with DISTINCT', 'SELECT DISTINCT id, name FROM t'],
    ['of a view', 'SELECT * FROM v'],
    ['of a table function', 'SELECT * FROM range(3)'],
    ['of a table with no key', 'SELECT * FROM nokey']
  ])('refuses editing %s', async (_name, sql) => {
    const db = await open(':memory:');
    await db.query(
      `CREATE TABLE t(id INTEGER PRIMARY KEY, name VARCHAR); CREATE TABLE u(id INTEGER); CREATE TABLE nokey(a INT);
       CREATE VIEW v AS SELECT * FROM t;
       INSERT INTO t VALUES (1,'a'); INSERT INTO u VALUES (1); INSERT INTO nokey VALUES (1)`
    );
    const { fields, context } = await editability(db, sql);
    expect(context.canEdit).toBe(false);
    expect(fields.every(f => f.isEditable === false)).toBe(true);
  });

  it('finds a table in the tab schema and in a schema the statement names', async () => {
    const db = await open(':memory:');
    await db.query(
      `CREATE SCHEMA s; CREATE TABLE s.t(id INTEGER PRIMARY KEY, v INT); INSERT INTO s.t VALUES (1, 2)`
    );
    const named = await editability(db, 'SELECT * FROM s.t');
    expect(named.context.tables.t.database).toBe('memory::s');
    const inTab = await editability(db, 'SELECT * FROM t', 'memory::s');
    expect(inTab.context.tables.t.database).toBe('memory::s');
    expect(inTab.context.canEdit).toBe(true);
  });

  it('updates, deletes and inserts through casts from text', async () => {
    const db = await open(':memory:');
    await db.query(
      `CREATE TABLE t(id INTEGER PRIMARY KEY, name VARCHAR, n DECIMAL(10,2), d DATE, flag BOOLEAN, tags VARCHAR[])`
    );
    const ins = await db.insertRow('memory::main', 't', {
      id: '1',
      name: 'a',
      n: '2.50',
      d: '2024-02-29',
      flag: 'true',
      tags: '[x, y]'
    });
    expect(ins.affectedRows).toBe(1);
    expect((await db.query('SELECT * FROM t')).rows).toEqual([
      { id: 1, name: 'a', n: '2.50', d: '2024-02-29', flag: true, tags: ['x', 'y'] }
    ]);

    // The key arrives as text from the grid; the column is an INTEGER.
    expect(
      await db.updateRow('memory::main', 't', { id: '1' }, { name: 'b', n: '3', d: null })
    ).toEqual({
      affectedRows: 1
    });
    expect((await db.query('SELECT name, n, d FROM t')).rows).toEqual([
      { name: 'b', n: '3.00', d: null }
    ]);

    expect(await db.deleteRow('memory::main', 't', { id: 1 })).toEqual({ affectedRows: 1 });
    expect(await db.deleteRow('memory::main', 't', { id: 1 })).toEqual({ affectedRows: 0 });
  });

  it('matches a BIGINT key above 2^53 by its digit string', async () => {
    const db = await open(':memory:');
    await db.query(
      `CREATE TABLE t(id BIGINT PRIMARY KEY, v INT); INSERT INTO t VALUES (9007199254740993, 1)`
    );
    const result = await db.query('SELECT * FROM t');
    expect(result.rows).toEqual([{ id: '9007199254740993', v: 1 }]);
    expect(await db.updateRow('memory::main', 't', { id: '9007199254740993' }, { v: 2 })).toEqual({
      affectedRows: 1
    });
    expect((await db.query('SELECT v FROM t')).rows).toEqual([{ v: 2 }]);
  });

  it('returns the new key of a sequence-backed column and inserts a row of defaults', async () => {
    const db = await open(':memory:');
    await db.query(
      `CREATE SEQUENCE seq; CREATE TABLE t(id INTEGER PRIMARY KEY DEFAULT nextval('seq'), v INT DEFAULT 5)`
    );
    expect(await db.insertRow('memory::main', 't', {})).toEqual({ affectedRows: 1, insertId: 1 });
    expect(await db.insertRow('memory::main', 't', { v: '9' })).toEqual({
      affectedRows: 1,
      insertId: 2
    });
    expect((await db.query('SELECT * FROM t ORDER BY id')).rows).toEqual([
      { id: 1, v: 5 },
      { id: 2, v: 9 }
    ]);
  });

  it('writes to the schema named in the database string, with odd names quoted', async () => {
    const db = await open(':memory:');
    await db.query(
      `CREATE SCHEMA "we ""ird"; CREATE TABLE "we ""ird"."t ""x"""("i d" INT PRIMARY KEY, "c ol" INT)`
    );
    const where = 'memory::we "ird';
    await db.insertRow(where, 't "x"', { 'i d': 1, 'c ol': 1 });
    await db.updateRow(where, 't "x"', { 'i d': 1 }, { 'c ol': '7' });
    expect((await db.query(`SELECT "c ol" AS c FROM "we ""ird"."t ""x"""`)).rows).toEqual([
      { c: 7 }
    ]);
  });

  it('updates, inserts and deletes rows in non-main schemas (DUCK-15: analytics, main2, odd"schema)', async () => {
    const db = await open(':memory:');
    await db.query(`
      CREATE SCHEMA analytics;
      CREATE TABLE analytics.events (id INT PRIMARY KEY, kind VARCHAR);
      CREATE SCHEMA main2;
      CREATE TABLE main2.t (id INT PRIMARY KEY, val VARCHAR);
      CREATE SCHEMA "odd""schema";
      CREATE TABLE "odd""schema".t (id INT PRIMARY KEY, note VARCHAR);
    `);

    // 1. analytics schema
    await db.insertRow('memory::analytics', 'events', { id: 1, kind: 'click' });
    expect((await db.query('SELECT * FROM analytics.events')).rows).toEqual([
      { id: 1, kind: 'click' }
    ]);
    await db.updateRow('memory::analytics', 'events', { id: 1 }, { kind: 'view' });
    expect((await db.query('SELECT * FROM analytics.events')).rows).toEqual([
      { id: 1, kind: 'view' }
    ]);
    await db.deleteRow('memory::analytics', 'events', { id: 1 });
    expect((await db.query('SELECT * FROM analytics.events')).rows).toEqual([]);

    // 2. main2 schema
    await db.insertRow('memory::main2', 't', { id: 10, val: 'initial' });
    await db.updateRow('memory::main2', 't', { id: 10 }, { val: 'updated' });
    expect((await db.query('SELECT * FROM main2.t')).rows).toEqual([{ id: 10, val: 'updated' }]);
    await db.deleteRow('memory::main2', 't', { id: 10 });
    expect((await db.query('SELECT * FROM main2.t')).rows).toEqual([]);

    // 3. odd"schema
    await db.insertRow('memory::odd"schema', 't', { id: 99, note: 'odd' });
    await db.updateRow('memory::odd"schema', 't', { id: 99 }, { note: 'fixed' });
    expect((await db.query('SELECT * FROM "odd""schema".t')).rows).toEqual([
      { id: 99, note: 'fixed' }
    ]);
    await db.deleteRow('memory::odd"schema', 't', { id: 99 });
    expect((await db.query('SELECT * FROM "odd""schema".t')).rows).toEqual([]);

    // Editability metadata checks
    const q1 = await editability(db, 'SELECT * FROM analytics.events');
    expect(q1.context.tables.events.database).toBe('memory::analytics');
    expect(q1.fields[0].database).toBe('memory::analytics');

    const q2 = await editability(db, 'SELECT * FROM main2.t');
    expect(q2.context.tables.t.database).toBe('memory::main2');
    expect(q2.fields[0].database).toBe('memory::main2');

    const q3 = await editability(db, 'SELECT * FROM "odd""schema".t');
    expect(q3.context.tables.t.database).toBe('memory::odd"schema');
    expect(q3.fields[0].database).toBe('memory::odd"schema');
  });

  it('refuses an unknown table or column instead of building SQL from the name', async () => {
    const db = await open(':memory:');
    await db.query('CREATE TABLE t(id INT PRIMARY KEY)');
    await expect(db.insertRow('memory::main', 'nope', { a: 1 })).rejects.toMatchObject({
      code: 'DUCKDB_NOT_FOUND'
    });
    await expect(
      db.insertRow('memory::main', 't', { 'x) VALUES (1); --': 1 })
    ).rejects.toMatchObject({
      code: 'DUCKDB_NOT_FOUND'
    });
    await expect(db.updateRow('memory::main', 't', {}, { id: 1 })).rejects.toThrow(
      /no primary key/
    );
  });
});

describe('native export', () => {
  const seeded = async () => {
    const db = await open(join(dir, 'src.duckdb'));
    await db.query(
      `CREATE SEQUENCE ids; CREATE TABLE t(id INTEGER PRIMARY KEY DEFAULT nextval('ids'), name VARCHAR, n DECIMAL(10,2));
       INSERT INTO t(name, n) VALUES ('a', 1.5), ('b,c', 2); CREATE VIEW v AS SELECT name FROM t`
    );
    return db;
  };
  const table = { kind: 'table', database: 'src', schema: 'main', table: 't' } as const;

  it('writes a table as CSV, JSON and Parquet and reports the rows', async () => {
    const db = await seeded();
    const csv = join(dir, 't.csv');
    expect(await db.exportNative({ source: table, format: 'csv', path: csv })).toEqual({
      path: csv,
      rows: 2
    });
    expect(readFileSync(csv, 'utf8')).toBe('id,name,n\n1,a,1.50\n2,"b,c",2.00\n');

    const json = join(dir, 't.json');
    await db.exportNative({ source: table, format: 'json', path: json });
    expect(JSON.parse(readFileSync(json, 'utf8'))).toEqual([
      { id: 1, name: 'a', n: 1.5 },
      { id: 2, name: 'b,c', n: 2 }
    ]);

    const parquet = join(dir, 't.parquet');
    await db.exportNative({ source: table, format: 'parquet', path: parquet });
    // Read it back through DuckDB itself.
    const other = await open(':memory:');
    expect(
      (await other.query(`SELECT count(*) AS n, sum(n) AS s FROM read_parquet('${parquet}')`)).rows
    ).toEqual([{ n: 2, s: '3.50' }]);
  });

  it('exports a view and a query, including a CSV read through the file reader', async () => {
    const db = await seeded();
    const view = join(dir, 'v.csv');
    await db.exportNative({ source: { ...table, table: 'v' }, format: 'csv', path: view });
    expect(readFileSync(view, 'utf8')).toBe('name\na\n"b,c"\n');

    const query = join(dir, 'q.csv');
    const out = await db.exportNative({
      source: {
        kind: 'query',
        database: 'src',
        sql: `SELECT upper(name) AS u FROM read_csv('${view}');`
      },
      format: 'csv',
      path: query
    });
    expect(out.rows).toBe(2);
    expect(readFileSync(query, 'utf8')).toBe('u\nA\n"B,C"\n');
  });

  it('cannot write to the database through a query', async () => {
    const db = await seeded();
    await expect(
      db.exportNative({
        source: { kind: 'query', sql: `SELECT nextval('ids') AS x` },
        format: 'csv',
        path: join(dir, 'x.csv')
      })
    ).rejects.toThrow();
    expect((await db.query(`SELECT currval('ids') AS c`)).rows).toEqual([{ c: 2 }]);
  });

  it('leaves no file behind when the query fails', async () => {
    const db = await seeded();
    const path = join(dir, 'bad.csv');
    await expect(
      db.exportNative({ source: { kind: 'query', sql: 'SELECT * FROM nope' }, format: 'csv', path })
    ).rejects.toThrow(/nope/);
    expect(existsSync(path)).toBe(false);
  });

  it('exports a whole database to a folder that IMPORT DATABASE reads back, sequence included', async () => {
    const db = await seeded();
    const folder = join(dir, 'dump');
    expect(
      await db.exportNative({
        source: { kind: 'database', database: 'src' },
        format: 'parquet',
        path: folder
      })
    ).toEqual({ path: folder });
    expect(readdirSync(folder).sort()).toEqual(['load.sql', 'schema.sql', 't.parquet']);
    expect(readFileSync(join(folder, 'schema.sql'), 'utf8')).toContain('CREATE SEQUENCE ids');

    const restored = await open(':memory:');
    await restored.query(`IMPORT DATABASE '${folder}'`);
    expect((await restored.query('SELECT id, name FROM t ORDER BY id')).rows).toEqual([
      { id: 1, name: 'a' },
      { id: 2, name: 'b,c' }
    ]);
    // The sequence continues where it stopped.
    await restored.query(`INSERT INTO t(name) VALUES ('c')`);
    expect((await restored.query('SELECT max(id) AS m FROM t')).rows).toEqual([{ m: 3 }]);
  });

  it('exports HUGEINT and UHUGEINT columns as text in Parquet, keeping every digit above 2^53 and max UHUGEINT', async () => {
    const db = await open(':memory:');
    await db.query(
      `CREATE TABLE huge (id INT, big HUGEINT, ubig UHUGEINT);
       INSERT INTO huge VALUES (1, 123456789012345678901234567890123456, 340282366920938463463374607431768211455)`
    );
    const parquet = join(dir, 'huge.parquet');
    const res = await db.exportNative({
      source: { kind: 'table', database: 'memory', schema: 'main', table: 'huge' },
      format: 'parquet',
      path: parquet
    });
    expect(res.convertedColumns).toEqual(['big', 'ubig']);
    const readBack = await open(':memory:');
    const readRows = await readBack.query<{ id: number; big: string; ubig: string }>(
      `SELECT * FROM read_parquet('${parquet}')`
    );
    expect(readRows.rows).toEqual([
      {
        id: 1,
        big: '123456789012345678901234567890123456',
        ubig: '340282366920938463463374607431768211455'
      }
    ]);
  });

  it('refuses EXPORT DATABASE when a table has a self-referencing foreign key, explaining how to proceed', async () => {
    const db = await open(join(dir, 'self_fk.duckdb'));
    await db.query(
      `CREATE TABLE employees (id INT PRIMARY KEY, manager_id INT, FOREIGN KEY (manager_id) REFERENCES employees(id))`
    );
    const folder = join(dir, 'dump_self_fk');
    await expect(
      db.exportNative({
        source: { kind: 'database', database: 'self_fk' },
        format: 'parquet',
        path: folder
      })
    ).rejects.toThrow(
      "DuckDB cannot export a table that references itself with a foreign key (employees). Export the tables one by one with 'Export to file…', or drop that foreign key first."
    );
  });
});

describe('native import', () => {
  const into = (extra: Partial<NativeImportRequest> & { path: string }): NativeImportRequest => ({
    database: 'memory',
    schema: 'main',
    table: 't',
    mode: 'create',
    ...extra
  });

  it('creates a table from a CSV with the types DuckDB infers', async () => {
    const db = await open(':memory:');
    const file = join(dir, 'trips.csv');
    writeFileSync(file, 'id,city,fare,day\n1,Oslo,12.5,2024-02-29\n2,"Lima, Peru",8,2024-03-01\n');
    const out = await db.importNative(into({ path: file }));
    expect(out).toEqual({
      format: 'csv',
      rows: 2,
      columns: [
        { name: 'id', type: 'BIGINT' },
        { name: 'city', type: 'VARCHAR' },
        { name: 'fare', type: 'DOUBLE' },
        { name: 'day', type: 'DATE' }
      ]
    });
    expect((await db.query('SELECT city FROM t ORDER BY id')).rows).toEqual([
      { city: 'Oslo' },
      { city: 'Lima, Peru' }
    ]);
  });

  it('reads a semicolon CSV, a TSV and a Parquet file written by DuckDB itself', async () => {
    const db = await open(':memory:');
    const semi = join(dir, 'semi.txt');
    writeFileSync(semi, 'a;b\n1;x\n2;y\n');
    expect(
      (await db.importNative(into({ path: semi, table: 'semi', delimiter: ';' }))).columns
    ).toEqual([
      { name: 'a', type: 'BIGINT' },
      { name: 'b', type: 'VARCHAR' }
    ]);
    const tsv = join(dir, 'tab.tsv');
    writeFileSync(tsv, 'a\tb\n1\tx\n');
    expect((await db.importNative(into({ path: tsv, table: 'tab' }))).rows).toBe(1);

    const parquet = join(dir, 'p.parquet');
    await db.query(`COPY (SELECT 7 AS n, 'z' AS s) TO '${parquet}' (FORMAT parquet)`);
    const out = await db.importNative(into({ path: parquet, table: 'pq' }));
    expect(out).toMatchObject({ format: 'parquet', rows: 1 });
    expect((await db.query('SELECT * FROM pq')).rows).toEqual([{ n: 7, s: 'z' }]);
  });

  it('reads newline-delimited JSON and a JSON array', async () => {
    const db = await open(':memory:');
    const lines = join(dir, 'l.jsonl');
    writeFileSync(lines, '{"a":1,"b":"x"}\n{"a":2,"b":"y"}\n');
    expect((await db.importNative(into({ path: lines, table: 'lines' }))).rows).toBe(2);
    const array = join(dir, 'a.json');
    writeFileSync(array, '[{"a":1},{"a":2},{"a":3}]');
    expect((await db.importNative(into({ path: array, table: 'arr' }))).rows).toBe(3);
  });

  it('appends by column name, whatever the order in the file', async () => {
    const db = await open(':memory:');
    await db.query('CREATE TABLE t(id INTEGER PRIMARY KEY, name VARCHAR, qty INTEGER)');
    await db.query(`INSERT INTO t VALUES (1, 'a', 1)`);
    const file = join(dir, 'more.csv');
    writeFileSync(file, 'qty,id,name\n5,2,b\n6,3,c\n');
    expect((await db.importNative(into({ path: file, mode: 'append' }))).rows).toBe(2);
    expect((await db.query('SELECT * FROM t ORDER BY id')).rows).toEqual([
      { id: 1, name: 'a', qty: 1 },
      { id: 2, name: 'b', qty: 5 },
      { id: 3, name: 'c', qty: 6 }
    ]);
  });

  it('is all or nothing: a bad row, or a duplicate key, leaves the table as it was', async () => {
    const db = await open(':memory:');
    await db.query('CREATE TABLE t(id INTEGER PRIMARY KEY, qty INTEGER)');
    await db.query('INSERT INTO t VALUES (1, 1)');
    const clash = join(dir, 'clash.csv');
    writeFileSync(clash, 'id,qty\n2,2\n1,9\n');
    await expect(db.importNative(into({ path: clash, mode: 'append' }))).rejects.toThrow();
    expect((await db.query('SELECT count(*) AS n FROM t')).rows).toEqual([{ n: 1 }]);

    const wrongType = join(dir, 'wrong.csv');
    writeFileSync(wrongType, 'id,qty\n5,5\n6,not-a-number\n');
    await expect(db.importNative(into({ path: wrongType, mode: 'append' }))).rejects.toThrow();
    expect((await db.query('SELECT count(*) AS n FROM t')).rows).toEqual([{ n: 1 }]);
  });

  it('refuses to create over an existing table, and says so with a code', async () => {
    const db = await open(':memory:');
    await db.query('CREATE TABLE t(a INT)');
    const file = join(dir, 'x.csv');
    writeFileSync(file, 'a\n1\n');
    await expect(db.importNative(into({ path: file }))).rejects.toMatchObject({
      code: expect.stringMatching(/^DUCKDB_/)
    });
    expect((await db.query('SELECT count(*) AS n FROM t')).rows).toEqual([{ n: 0 }]);
  });

  it('imports into the schema it is told, from a path with a quote in it', async () => {
    const db = await open(':memory:');
    await db.query('CREATE SCHEMA s');
    const file = join(dir, "o'brien.csv");
    writeFileSync(file, 'a\n1\n');
    await db.importNative(into({ path: file, schema: 's', table: 'odd"name' }));
    expect((await db.getTables('memory', 's')).map(t => t.name)).toEqual(['odd"name']);
  });

  it('refuses an empty 0-byte file without creating a table', async () => {
    const db = await open(':memory:');
    const emptyFile = join(dir, 'empty.csv');
    writeFileSync(emptyFile, '');
    await expect(db.importNative(into({ path: emptyFile, table: 'empty_tab' }))).rejects.toThrow(
      'The file is empty.'
    );
    expect((await db.getTables('memory', 'main')).map(t => t.name)).not.toContain('empty_tab');
  });

  it('warns on ragged CSV, but clean, quoted-newline and header-only files do not warn', async () => {
    const db = await open(':memory:');

    // 1. Clean file: no warning
    const cleanFile = join(dir, 'clean.csv');
    writeFileSync(cleanFile, 'a,b,c\n1,2,3\n4,5,6\n');
    const cleanRes = await db.importNative(into({ path: cleanFile, table: 't_clean' }));
    expect(cleanRes.rows).toBe(2);
    expect(cleanRes.warning).toBeUndefined();

    // 2. Quoted newline file: no warning
    const quotedFile = join(dir, 'quoted.csv');
    writeFileSync(quotedFile, 'a,b,c\n1,"hello\nworld",3\n4,5,6\n');
    const quotedRes = await db.importNative(into({ path: quotedFile, table: 't_quoted' }));
    expect(quotedRes.rows).toBe(2);
    expect(quotedRes.warning).toBeUndefined();

    // 3. Header only file: no warning
    const headerOnlyFile = join(dir, 'header_only.csv');
    writeFileSync(headerOnlyFile, 'a,b,c\n');
    const headerRes = await db.importNative(into({ path: headerOnlyFile, table: 't_header' }));
    expect(headerRes.rows).toBe(0);
    expect(headerRes.warning).toBeUndefined();

    // 4. Ragged file: warns about missing rows
    const raggedFile = join(dir, 'ragged.csv');
    writeFileSync(raggedFile, 'a,b,c\n1,2,3\n4,5\n6,7,8,9\n');
    const raggedRes = await db.importNative(into({ path: raggedFile, table: 't_ragged' }));
    expect(raggedRes.rows).toBe(1);
    expect(raggedRes.warning).toBe(
      '3 rows in the file were not imported; the file may be malformed (rows with a different number of columns). Check it, or fix the file and import again.'
    );
  });
});
