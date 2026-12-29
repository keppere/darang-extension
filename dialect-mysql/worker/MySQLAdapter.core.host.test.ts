import { describe, it, expect, afterAll, vi } from 'vitest';
import { EventEmitter } from 'events';
import { Readable } from 'stream';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as net from 'net';
import type { Pool, PoolConnection } from 'mysql2/promise';
import {
  enrichMysqlError,
  buildMysqlSslOptions,
  mysqlEndpoint,
  mysqlLogin,
  MYSQL_SNAPSHOT_SQL_MODE
} from './MySQLAdapter.core';
import { MySQLAdapter } from './MySQLAdapter';
import type { ConnectionConfig, SslConfig } from '@shared/types/connection.types';

/** Test doubles carry only the driver members the adapter touches, so they are typed as the driver objects here. */
const asPool = (fake: object): Pool => fake as Pool;
const asPoolConnection = (fake: object): PoolConnection => fake as PoolConnection;

const baseConfig = (over: Partial<ConnectionConfig> = {}): ConnectionConfig =>
  ({
    id: '1',
    name: 'c',
    dialect: 'mysql',
    host: 'h',
    port: 3306,
    user: 'u',
    ...over
  }) as ConnectionConfig;

describe('enrichMysqlError', () => {
  it('appends code / errno / SQLSTATE to a mysql2 error message', () => {
    const err = Object.assign(new Error("Table 'd.x' doesn't exist"), {
      sqlMessage: "Table 'd.x' doesn't exist",
      code: 'ER_NO_SUCH_TABLE',
      errno: 1146,
      sqlState: '42S02'
    });
    expect(enrichMysqlError(err).message).toBe(
      "Table 'd.x' doesn't exist (ER_NO_SUCH_TABLE, 1146, SQLSTATE 42S02)"
    );
  });

  it('passes a plain Error through unchanged and keeps the code property', () => {
    expect(enrichMysqlError(new Error('boom')).message).toBe('boom');
    const withCode = Object.assign(new Error('x'), { code: 'ER_PARSE_ERROR' });
    expect((enrichMysqlError(withCode) as { code?: string }).code).toBe('ER_PARSE_ERROR');
  });
});

describe('buildMysqlSslOptions', () => {
  it('returns undefined when SSL is off (no sslConfig, no legacy boolean)', () => {
    expect(buildMysqlSslOptions(baseConfig())).toBeUndefined();
    expect(buildMysqlSslOptions(baseConfig({ sslConfig: { mode: 'disable' } }))).toBeUndefined();
  });

  it('legacy ssl:true and mode "require" keep the previous no-validation behavior', () => {
    expect(buildMysqlSslOptions(baseConfig({ ssl: true }))).toEqual({ rejectUnauthorized: false });
    expect(buildMysqlSslOptions(baseConfig({ sslConfig: { mode: 'require' } }))).toEqual({
      rejectUnauthorized: false
    });
  });

  // mysql2 checks the hostname only when `verifyIdentity` is set — it never
  // does on its own, and ignores any `checkServerIdentity` passed in `ssl`.
  it('verify-full validates the chain and asks mysql2 to check the hostname', () => {
    expect(buildMysqlSslOptions(baseConfig({ sslConfig: { mode: 'verify-full' } }))).toEqual({
      rejectUnauthorized: true,
      verifyIdentity: true
    });
  });

  it('verify-ca validates the chain but not the hostname (libpq parity)', () => {
    expect(buildMysqlSslOptions(baseConfig({ sslConfig: { mode: 'verify-ca' } }))).toEqual({
      rejectUnauthorized: true
    });
  });

  it('require never asks for a hostname check', () => {
    const opts = buildMysqlSslOptions(baseConfig({ sslConfig: { mode: 'require' } }))!;
    expect(opts).not.toHaveProperty('verifyIdentity');
    expect(opts).not.toHaveProperty('checkServerIdentity');
  });

  it('sslConfig takes precedence over the legacy ssl boolean', () => {
    expect(
      buildMysqlSslOptions(baseConfig({ ssl: true, sslConfig: { mode: 'disable' } }))
    ).toBeUndefined();
  });

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mysql-ssl-test-'));
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const writeCert = (name: string, body: string) => {
    const p = path.join(tmp, name);
    fs.writeFileSync(p, body);
    return p;
  };

  it('reads the CA / client cert / key files eagerly', () => {
    const opts = buildMysqlSslOptions(
      baseConfig({
        sslConfig: {
          mode: 'verify-full',
          caCertPath: writeCert('ca.pem', 'CA-BODY'),
          clientCertPath: writeCert('client.pem', 'CERT-BODY'),
          clientKeyPath: writeCert('client.key', 'KEY-BODY')
        }
      })
    );
    expect(opts).toEqual({
      rejectUnauthorized: true,
      verifyIdentity: true,
      ca: 'CA-BODY',
      cert: 'CERT-BODY',
      key: 'KEY-BODY'
    });
  });

  it('leaves cert/key undefined when only a CA path is given', () => {
    const opts = buildMysqlSslOptions(
      baseConfig({ sslConfig: { mode: 'verify-full', caCertPath: writeCert('ca2.pem', 'CA') } })
    )!;
    expect(opts).toEqual({ rejectUnauthorized: true, verifyIdentity: true, ca: 'CA' });
    expect(opts.cert).toBeUndefined();
    expect(opts.key).toBeUndefined();
  });

  it('surfaces an unreadable certificate file as a clear error', () => {
    expect(() =>
      buildMysqlSslOptions(
        baseConfig({
          sslConfig: { mode: 'verify-ca', caCertPath: path.join(tmp, 'does-not-exist.pem') }
        })
      )
    ).toThrow(/Failed to read SSL certificate file/);
  });
});

describe('mysqlLogin', () => {
  it('may ask the server for its login key only when the connection uses no TLS', () => {
    const withMode = (mode: SslConfig['mode']) =>
      mysqlLogin(baseConfig({ sslConfig: { mode } }), 'pw').allowPublicKeyRetrieval;
    expect(mysqlLogin(baseConfig({}), 'pw').allowPublicKeyRetrieval).toBe(true);
    expect(withMode('disable')).toBe(true);
    expect(withMode('require')).toBe(false);
    expect(withMode('verify-full')).toBe(false);
    expect(mysqlLogin(baseConfig({ ssl: true }), 'pw').allowPublicKeyRetrieval).toBe(false);
  });
});

describe('mysqlEndpoint', () => {
  it('connects to the configured host and port', () => {
    expect(mysqlEndpoint(baseConfig({ host: 'db.example.com', port: 3307 }))).toEqual({
      host: 'db.example.com',
      port: 3307
    });
  });

  it('through a tunnel, names the real server to mysql2 but connects to the tunnel', async () => {
    const server = net.createServer(sock => sock.end('hi'));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    try {
      const endpoint = mysqlEndpoint(
        baseConfig({ host: '127.0.0.1', port, tlsServername: 'db.example.com' })
      );
      // mysql2 takes the TLS server name (checked by verify-full) from `host`.
      expect(endpoint.host).toBe('db.example.com');
      const sock = endpoint.stream!();
      const reply = await new Promise<string>((resolve, reject) => {
        sock.once('data', d => resolve(d.toString()));
        sock.once('error', reject);
      });
      expect(reply).toBe('hi');
      sock.destroy();
    } finally {
      server.close();
    }
  });
});

describe('enrichMysqlError on MariaDB', () => {
  it('leaves out the name the driver takes from the list of MySQL', () => {
    const err = Object.assign(new Error('CONSTRAINT `c` failed'), {
      code: 'ER_INNODB_AUTOEXTEND_SIZE_OUT_OF_RANGE',
      errno: 4025,
      sqlState: '23000'
    });
    expect(enrichMysqlError(err, true).message).toBe(
      'CONSTRAINT `c` failed (4025, SQLSTATE 23000)'
    );
    expect(enrichMysqlError(err).message).toContain('ER_INNODB_AUTOEXTEND_SIZE_OUT_OF_RANGE');
  });
});

describe('MySQLAdapter.resolveTypeName', () => {
  const a = new MySQLAdapter();
  it('maps the mysql2 type codes that used to fall through to UNKNOWN', () => {
    expect(a.resolveTypeName(245)).toBe('JSON');
    expect(a.resolveTypeName(6)).toBe('NULL');
    expect(a.resolveTypeName(7)).toBe('TIMESTAMP');
    expect(a.resolveTypeName(247)).toBe('ENUM');
    expect(a.resolveTypeName(248)).toBe('SET');
    expect(a.resolveTypeName(0)).toBe('DECIMAL');
  });
  it('still returns UNKNOWN for a genuinely unknown code', () => {
    expect(a.resolveTypeName(9999)).toBe('UNKNOWN');
  });
});

describe('MySQLAdapter cancelQuery and maxRows', () => {
  function createMockConnection(threadId: number) {
    const stream = new Readable({
      objectMode: true,
      read() {}
    });
    const queryEmitter = Object.assign(new EventEmitter(), { stream: vi.fn(() => stream) });

    const rawConn = {
      query: vi.fn((_sql: string | { sql: string }, _params?: unknown[]) => queryEmitter)
    };

    const release = vi.fn();
    const destroy = vi.fn();

    const conn = {
      threadId,
      connection: rawConn,
      release,
      destroy,
      query: vi.fn().mockResolvedValue([[], []])
    };

    return { conn, queryEmitter, stream, release, destroy };
  }

  /** Sends a row as mysql2 does with `rowsAsArray`: the columns first, then the values. */
  function pushRow(
    { queryEmitter, stream }: ReturnType<typeof createMockConnection>,
    row: Record<string, unknown>
  ) {
    if (!announced.has(queryEmitter)) {
      announced.add(queryEmitter);
      queryEmitter.emit(
        'fields',
        Object.keys(row).map(name => ({ name, type: 3, flags: 0 }))
      );
    }
    stream.push(Object.values(row));
  }
  const announced = new WeakSet<object>();

  function setupAdapterWithPool(
    adapter: MySQLAdapter,
    connections: ReturnType<typeof createMockConnection>[]
  ) {
    let connIdx = 0;
    adapter.pool = asPool({
      getConnection: vi.fn(async () => {
        const c = connections[connIdx++];
        if (!c) throw new Error('No more mock connections');
        return asPoolConnection(c.conn);
      })
    });
    adapter.config = baseConfig();
  }

  it('manages concurrent queryIds and cancels only the targeted thread', async () => {
    const a = new MySQLAdapter();
    const c1 = createMockConnection(101);
    const c2 = createMockConnection(102);
    setupAdapterWithPool(a, [c1, c2]);

    const killSpy = vi.spyOn(a, 'killThread').mockResolvedValue(undefined);

    // Launch query 1
    const p1 = a.query(
      'SELECT SLEEP(10)',
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        queryId: 'q-concurrent-1'
      }
    );
    // Launch query 2
    const p2 = a.query(
      'SELECT SLEEP(10)',
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        queryId: 'q-concurrent-2'
      }
    );

    // Wait microtask so both connections are checked out and activeQueries populated
    await Promise.resolve();
    await Promise.resolve();

    expect(a.activeQueries.get('q-concurrent-1')?.threadId).toBe(101);
    expect(a.activeQueries.get('q-concurrent-2')?.threadId).toBe(102);

    // Cancel only query 1
    const cancelRes = await a.cancelQuery('q-concurrent-1');
    expect(cancelRes).toBe(true);

    expect(killSpy).toHaveBeenCalledWith(101);
    expect(killSpy).not.toHaveBeenCalledWith(102);

    // Emit end on c1 stream (which triggers ECANCEL rejection on cancelled query)
    c1.stream.push(null);

    await expect(p1).rejects.toMatchObject({ code: 'ECANCEL' });

    // Query 2 emits a normal row and completes successfully
    pushRow(c2, { val: 42 });
    c2.stream.push(null);

    const res2 = await p2;
    expect(res2.rows).toEqual([{ val: 42 }]);
  });

  it('resolves false for unknown or already finished queryIds', async () => {
    const a = new MySQLAdapter();
    const c = createMockConnection(103);
    setupAdapterWithPool(a, [c]);

    // Unknown id
    expect(await a.cancelQuery('non-existent-id')).toBe(false);

    // Run query to completion
    const p = a.query('SELECT 1', [], undefined, undefined, undefined, undefined, undefined, {
      queryId: 'q-finished'
    });
    await new Promise(resolve => setImmediate(resolve));
    pushRow(c, { num: 1 });
    c.stream.push(null);
    await p;

    // Id is now finished, activeQueries has been deleted
    expect(await a.cancelQuery('q-finished')).toBe(false);
  });

  it('swallows errors when killThread fails and resolves false', async () => {
    const a = new MySQLAdapter();
    const c = createMockConnection(104);
    setupAdapterWithPool(a, [c]);

    vi.spyOn(a, 'killThread').mockRejectedValue(new Error('Unknown thread id: 104'));

    const p = a.query('SELECT 1', [], undefined, undefined, undefined, undefined, undefined, {
      queryId: 'q-kill-fail'
    });
    await Promise.resolve();

    expect(await a.cancelQuery('q-kill-fail')).toBe(false);

    pushRow(c, { n: 1 });
    c.stream.push(null);
    await p;
  });

  it('guarantees thread record is removed before connection is released or destroyed to the pool', async () => {
    const a = new MySQLAdapter();
    const c = createMockConnection(105);
    setupAdapterWithPool(a, [c]);

    let hadRecordDuringRelease: boolean | undefined;
    c.release.mockImplementation(() => {
      hadRecordDuringRelease = a.activeQueries.has('q-order-check');
    });

    const p = a.query('SELECT 1', [], undefined, undefined, undefined, undefined, undefined, {
      queryId: 'q-order-check'
    });
    await new Promise(resolve => setImmediate(resolve));

    pushRow(c, { ok: 1 });
    c.stream.push(null);
    await p;

    expect(c.release).toHaveBeenCalled();
    expect(hadRecordDuringRelease).toBe(false);
    expect(a.activeQueries.has('q-order-check')).toBe(false);

    // Also assert on cancel exit path
    const cCancel = createMockConnection(106);
    setupAdapterWithPool(a, [cCancel]);
    vi.spyOn(a, 'killThread').mockResolvedValue(undefined);

    let hadRecordDuringDestroy: boolean | undefined;
    cCancel.destroy.mockImplementation(() => {
      hadRecordDuringDestroy = a.activeQueries.has('q-cancel-order');
    });

    const pCancel = a.query('SELECT 1', [], undefined, undefined, undefined, undefined, undefined, {
      queryId: 'q-cancel-order'
    });
    await Promise.resolve();

    await a.cancelQuery('q-cancel-order');
    cCancel.stream.push(null);

    await expect(pCancel).rejects.toMatchObject({ code: 'ECANCEL' });
    expect(cCancel.destroy).toHaveBeenCalled();
    expect(hadRecordDuringDestroy).toBe(false);
    expect(a.activeQueries.has('q-cancel-order')).toBe(false);
  });

  it('stops reading at maxRows + 1, issues KILL QUERY, destroys connection, and marks truncated', async () => {
    const a = new MySQLAdapter();
    const c = createMockConnection(107);
    setupAdapterWithPool(a, [c]);

    const killSpy = vi.spyOn(a, 'killThread').mockResolvedValue(undefined);

    const onRowBatch = vi.fn();
    const p = a.query(
      'SELECT id FROM big_table',
      [],
      undefined,
      onRowBatch,
      undefined,
      undefined,
      undefined,
      { maxRows: 2 }
    );
    await Promise.resolve();

    // Push 3 rows (maxRows + 1)
    pushRow(c, { id: 1 });
    pushRow(c, { id: 2 });
    pushRow(c, { id: 3 });

    const result = await p;

    // Statement killed on separate connection
    expect(killSpy).toHaveBeenCalledWith(107);

    // Connection destroyed rather than released to prevent half-read state in pool
    expect(c.destroy).toHaveBeenCalled();
    expect(c.release).not.toHaveBeenCalled();

    // Exactly 2 rows delivered to onRowBatch, 3rd row dropped
    expect(onRowBatch).toHaveBeenCalledWith([{ id: 1 }, { id: 2 }], 0);
    expect(result.rowCount).toBe(2);
    expect(result.truncated).toBe(true);
  });

  it('exact-fit does not truncate and releases connection to pool', async () => {
    const a = new MySQLAdapter();
    const c = createMockConnection(108);
    setupAdapterWithPool(a, [c]);

    const killSpy = vi.spyOn(a, 'killThread').mockResolvedValue(undefined);

    const p = a.query(
      'SELECT id FROM two_rows',
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { maxRows: 2 }
    );
    await Promise.resolve();

    // Exactly 2 rows then EOF
    pushRow(c, { id: 1 });
    pushRow(c, { id: 2 });
    c.stream.push(null);

    const result = await p;

    expect(killSpy).not.toHaveBeenCalled();
    expect(c.release).toHaveBeenCalled();
    expect(c.destroy).not.toHaveBeenCalled();
    expect(result.rows).toEqual([{ id: 1 }, { id: 2 }]);
    expect(result.rowCount).toBe(2);
    expect(result.truncated).toBeUndefined();
  });

  // 1.6.0 UAT R-1: `CALL` of a procedure with two SELECTs showed one grid with the second set's columns, the first
  // set's row reading NULL, NULL. R2-1: with a large first set, the rows still in the stream's buffer when the second
  // set's columns were parsed went to the second set.
  it('keeps each result set of a CALL apart, with its own columns', async () => {
    const a = new MySQLAdapter();
    const c = createMockConnection(109);
    setupAdapterWithPool(a, [c]);
    const tick = () => new Promise(resolve => setImmediate(resolve));
    // As mysql2 does: 'result' as each row is parsed, then the row into the stream.
    const parse = (row: unknown[]) => {
      c.queryEmitter.emit('result', row);
      c.stream.push(row);
    };
    const batches: Array<{ set: number | undefined; rows: unknown[] }> = [];

    const p = a.query('CALL two_sets()', [], undefined, (rows, set) => {
      batches.push({ set, rows });
    });
    await tick();
    c.queryEmitter.emit('fields', [{ name: 'r1', type: 3, flags: 0 }]);
    // The reader pauses after 100 rows, so the last 50 are still buffered when the next set's columns arrive.
    for (let i = 1; i <= 150; i++) parse([i]);
    c.queryEmitter.emit('fields', [{ name: 'r2', type: 253, flags: 0 }]);
    parse(['tail']);
    c.queryEmitter.emit('fields', []);
    c.stream.push(null);
    const result = await p;

    expect(result.fields.map(f => f.name)).toEqual(['r1']);
    expect(result.rowCount).toBe(150);
    expect(result.additionalResults?.map(set => set.fields.map(f => f.name))).toEqual([['r2']]);
    expect(result.additionalResults?.[0].rowCount).toBe(1);
    const rowsOf = (set: number) => batches.filter(b => b.set === set).flatMap(b => b.rows);
    expect(rowsOf(0)).toHaveLength(150);
    expect(rowsOf(1)).toEqual([{ r2: 'tail' }]);
  });

  it("asks for date/time values as the server's own text, per query", async () => {
    const a = new MySQLAdapter();
    const c = createMockConnection(110);
    setupAdapterWithPool(a, [c]);

    const p = a.query('SELECT 1');
    await Promise.resolve();
    c.stream.push(null);
    await p;

    expect(c.conn.connection.query).toHaveBeenCalledWith(
      expect.objectContaining({ sql: 'SELECT 1', dateStrings: true })
    );
  });

  it('reports the session zone with TIMESTAMP columns, once per connection', async () => {
    const a = new MySQLAdapter();
    const c = createMockConnection(111);
    c.conn.query.mockResolvedValue([[{ tz: 'SYSTEM', sys: 'UTC' }], []]);
    setupAdapterWithPool(a, [c, c]);

    const run = async () => {
      const p = a.query('SELECT ts, dt FROM t');
      await Promise.resolve();
      c.queryEmitter.emit('fields', [
        { name: 'ts', type: 7, flags: 1 },
        { name: 'dt', type: 12, flags: 1 }
      ]);
      c.stream.push(['2026-10-17 09:00:00', '2026-10-17 09:00:00']);
      c.stream.push(null);
      return p;
    };

    const first = await run();
    expect(first.fields[0]).toMatchObject({ temporal: 'instant', sessionZone: 'UTC' });
    expect(first.fields[1]).toMatchObject({ temporal: 'wallclock' });
    expect(first.fields[1].sessionZone).toBeUndefined();
    expect(c.conn.query).toHaveBeenCalledTimes(1);

    // A second query on the same connection reuses the zone.
    c.stream = new Readable({ objectMode: true, read() {} });
    c.queryEmitter.stream = vi.fn(() => c.stream);
    await run();
    expect(c.conn.query).toHaveBeenCalledTimes(1);
  });

  it('does not read the session zone when no column is a TIMESTAMP', async () => {
    const a = new MySQLAdapter();
    const c = createMockConnection(112);
    setupAdapterWithPool(a, [c]);

    const p = a.query('SELECT dt FROM t');
    await Promise.resolve();
    c.queryEmitter.emit('fields', [{ name: 'dt', type: 12, flags: 1 }]);
    c.stream.push(['2026-10-17 09:00:00']);
    c.stream.push(null);
    const res = await p;

    expect(res.fields[0].temporal).toBe('wallclock');
    expect(c.conn.query).not.toHaveBeenCalled();
  });

  it('keeps original ER_QUERY_INTERRUPTED code when cancelled flag was not set (e.g. server timeout)', async () => {
    const a = new MySQLAdapter();
    const c = createMockConnection(109);
    setupAdapterWithPool(a, [c]);

    const p = a.query('SELECT 1');
    await Promise.resolve();

    const timeoutErr = Object.assign(
      new Error('Query execution was interrupted, max_statement_time exceeded'),
      {
        code: 'ER_QUERY_INTERRUPTED',
        errno: 3024
      }
    );

    c.queryEmitter.emit('error', timeoutErr);

    await expect(p).rejects.toMatchObject({ code: 'ER_QUERY_INTERRUPTED' });
  });

  it('runs on a pool-acquired connection when background: true, bypassing activeTransaction', async () => {
    const a = new MySQLAdapter();
    const tx = createMockConnection(201);
    a.activeTransaction = asPoolConnection(tx.conn);

    const poolConn = createMockConnection(202);
    const getConnectionSpy = vi.fn().mockResolvedValue(poolConn.conn);
    a.pool = asPool({ getConnection: getConnectionSpy });
    a.config = baseConfig();

    const p = a.query('SELECT 1', [], undefined, undefined, undefined, undefined, undefined, {
      background: true
    });
    await new Promise(resolve => setImmediate(resolve));

    pushRow(poolConn, { val: 42 });
    poolConn.stream.push(null);

    const res = await p;

    expect(getConnectionSpy).toHaveBeenCalled();
    expect(poolConn.conn.connection.query).toHaveBeenCalled();
    expect(tx.conn.connection.query).not.toHaveBeenCalled();
    expect(a.activeTransaction).toBe(tx.conn);
    expect(poolConn.release).toHaveBeenCalled();
    expect(tx.release).not.toHaveBeenCalled();
    expect(res.rows).toEqual([{ val: 42 }]);
  });

  it('still uses activeTransaction when background is not set (regression guard)', async () => {
    const a = new MySQLAdapter();
    const tx = createMockConnection(203);
    a.activeTransaction = asPoolConnection(tx.conn);

    const poolConn = createMockConnection(204);
    const getConnectionSpy = vi.fn().mockResolvedValue(poolConn.conn);
    a.pool = asPool({ getConnection: getConnectionSpy });
    a.config = baseConfig();

    const p = a.query('SELECT 1');
    await new Promise(resolve => setImmediate(resolve));

    pushRow(tx, { val: 99 });
    tx.stream.push(null);

    const res = await p;

    expect(getConnectionSpy).not.toHaveBeenCalled();
    expect(tx.conn.connection.query).toHaveBeenCalled();
    expect(poolConn.conn.connection.query).not.toHaveBeenCalled();
    expect(a.activeTransaction).toBe(tx.conn);
    expect(tx.release).not.toHaveBeenCalled();
    expect(res.rows).toEqual([{ val: 99 }]);
  });

  describe('MySQLAdapter readOnly execution', () => {
    it('sets the session read-only, runs inside a transaction, rolls back, restores the flag and releases', async () => {
      const a = new MySQLAdapter();
      const tx = createMockConnection(301);
      a.activeTransaction = asPoolConnection(tx.conn);

      const poolConn = createMockConnection(302);
      const executedSql: string[] = [];

      poolConn.conn.query.mockImplementation(async (sql: string) => {
        executedSql.push(sql);
        return [[], []];
      });
      poolConn.conn.connection.query.mockImplementation((q: string | { sql: string }) => {
        executedSql.push(typeof q === 'string' ? q : q.sql);
        return poolConn.queryEmitter;
      });

      setupAdapterWithPool(a, [poolConn]);

      const p = a.query(
        'SELECT val FROM safe_table',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { readOnly: true }
      );
      await new Promise(resolve => setImmediate(resolve));

      pushRow(poolConn, { val: 'safe-mysql' });
      poolConn.stream.push(null);

      const res = await p;

      expect(executedSql).toEqual([
        'SELECT @@session.transaction_read_only AS ro',
        'SET SESSION TRANSACTION READ ONLY',
        'START TRANSACTION',
        'SELECT val FROM safe_table',
        'ROLLBACK',
        'SET SESSION TRANSACTION READ WRITE'
      ]);
      expect(res.rows).toEqual([{ val: 'safe-mysql' }]);
      expect(a.activeTransaction).toBe(tx.conn);
      expect(tx.conn.connection.query).not.toHaveBeenCalled();
      expect(poolConn.release).toHaveBeenCalled();
      expect(poolConn.destroy).not.toHaveBeenCalled();
    });

    it('destroys connection and preserves error code when statement fails in readOnly', async () => {
      const a = new MySQLAdapter();
      const tx = createMockConnection(303);
      a.activeTransaction = asPoolConnection(tx.conn);

      const poolConn = createMockConnection(304);
      const executedSql: string[] = [];

      poolConn.conn.query.mockImplementation(async (sql: string) => {
        executedSql.push(sql);
        return [[], []];
      });
      poolConn.conn.connection.query.mockImplementation((q: string | { sql: string }) => {
        executedSql.push(typeof q === 'string' ? q : q.sql);
        return poolConn.queryEmitter;
      });

      setupAdapterWithPool(a, [poolConn]);

      const p = a.query(
        'INSERT INTO t VALUES (1)',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { readOnly: true }
      );
      await vi.waitFor(() => {
        expect(poolConn.conn.connection.query).toHaveBeenCalled();
      });

      const writeErr = Object.assign(
        new Error('Cannot execute statement in a READ ONLY transaction'),
        {
          code: 'ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION',
          errno: 1792,
          sqlState: '25006'
        }
      );
      poolConn.queryEmitter.emit('error', writeErr);

      await expect(p).rejects.toMatchObject({
        code: 'ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION'
      });
      await expect(p).rejects.toThrow(/1792/);

      expect(executedSql).toEqual([
        'SELECT @@session.transaction_read_only AS ro',
        'SET SESSION TRANSACTION READ ONLY',
        'START TRANSACTION',
        'INSERT INTO t VALUES (1)'
      ]);
      expect(poolConn.destroy).toHaveBeenCalled();
      expect(poolConn.release).not.toHaveBeenCalled();
      expect(a.activeTransaction).toBe(tx.conn);
      expect(tx.conn.connection.query).not.toHaveBeenCalled();
    });

    it('destroys connection when ROLLBACK fails', async () => {
      const a = new MySQLAdapter();
      const poolConn = createMockConnection(305);

      poolConn.conn.query.mockImplementation(async (sql: string) => {
        if (sql === 'ROLLBACK') {
          throw new Error('rollback connection lost');
        }
        return [[], []];
      });

      setupAdapterWithPool(a, [poolConn]);

      const p = a.query('SELECT 1', [], undefined, undefined, undefined, undefined, undefined, {
        readOnly: true
      });
      await new Promise(resolve => setImmediate(resolve));

      pushRow(poolConn, { val: 1 });
      poolConn.stream.push(null);

      const res = await p;
      expect(res.rows).toEqual([{ val: 1 }]);
      expect(poolConn.destroy).toHaveBeenCalled();
      expect(poolConn.release).not.toHaveBeenCalled();
    });

    it('destroys connection on cancelled readOnly query and sets ECANCEL', async () => {
      const a = new MySQLAdapter();
      const poolConn = createMockConnection(306);
      setupAdapterWithPool(a, [poolConn]);

      vi.spyOn(a, 'killThread').mockResolvedValue(undefined);

      const p = a.query(
        'SELECT SLEEP(10)',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { readOnly: true, queryId: 'ro-cancel-mysql' }
      );
      await Promise.resolve();

      expect(a.activeQueries.get('ro-cancel-mysql')?.threadId).toBe(306);

      const cancelRes = await a.cancelQuery('ro-cancel-mysql');
      expect(cancelRes).toBe(true);

      poolConn.stream.push(null);

      await expect(p).rejects.toMatchObject({ code: 'ECANCEL' });
      expect(poolConn.destroy).toHaveBeenCalled();
      expect(poolConn.release).not.toHaveBeenCalled();
    });

    it('does not route compound DDL to queryCompound when readOnly: true', async () => {
      const a = new MySQLAdapter();
      const poolConn = createMockConnection(307);
      setupAdapterWithPool(a, [poolConn]);

      const compoundSpy = vi.spyOn(a, 'queryCompound').mockResolvedValue(undefined);

      const compoundSql =
        'CREATE TRIGGER trg_test BEFORE INSERT ON t FOR EACH ROW BEGIN SET NEW.x = 1; END';

      const p = a.query(compoundSql, [], undefined, undefined, undefined, undefined, undefined, {
        readOnly: true
      });
      await vi.waitFor(() => {
        expect(poolConn.conn.connection.query).toHaveBeenCalled();
      });

      const writeErr = Object.assign(
        new Error('Cannot execute statement in a READ ONLY transaction'),
        {
          code: 'ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION',
          errno: 1792,
          sqlState: '25006'
        }
      );
      poolConn.queryEmitter.emit('error', writeErr);

      await expect(p).rejects.toMatchObject({
        code: 'ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION'
      });
      expect(compoundSpy).not.toHaveBeenCalled();
      expect(poolConn.destroy).toHaveBeenCalled();
    });

    it('restores a session that was already read-only to READ ONLY, not READ WRITE', async () => {
      const a = new MySQLAdapter();
      const poolConn = createMockConnection(308);
      const executedSql: string[] = [];
      poolConn.conn.query.mockImplementation(async (sql: string) => {
        executedSql.push(sql);
        return sql.startsWith('SELECT @@session') ? [[{ ro: 1 }], []] : [[], []];
      });
      setupAdapterWithPool(a, [poolConn]);

      const p = a.query('SELECT 1', [], undefined, undefined, undefined, undefined, undefined, {
        readOnly: true
      });
      await new Promise(resolve => setImmediate(resolve));
      pushRow(poolConn, { val: 1 });
      poolConn.stream.push(null);
      await p;

      expect(executedSql[executedSql.length - 1]).toBe('SET SESSION TRANSACTION READ ONLY');
      expect(poolConn.release).toHaveBeenCalled();
    });

    it('destroys the connection when the session flag cannot be restored', async () => {
      const a = new MySQLAdapter();
      const poolConn = createMockConnection(309);
      poolConn.conn.query.mockImplementation(async (sql: string) => {
        if (sql === 'SET SESSION TRANSACTION READ WRITE') throw new Error('connection lost');
        return [[], []];
      });
      setupAdapterWithPool(a, [poolConn]);

      const p = a.query('SELECT 1', [], undefined, undefined, undefined, undefined, undefined, {
        readOnly: true
      });
      await new Promise(resolve => setImmediate(resolve));
      pushRow(poolConn, { val: 1 });
      poolConn.stream.push(null);
      await p;

      expect(poolConn.destroy).toHaveBeenCalled();
      expect(poolConn.release).not.toHaveBeenCalled();
    });

    it('never leaves the flag set when SET SESSION itself fails', async () => {
      const a = new MySQLAdapter();
      const poolConn = createMockConnection(310);
      poolConn.conn.query.mockImplementation(async (sql: string) => {
        if (sql === 'SET SESSION TRANSACTION READ ONLY') throw new Error('denied');
        return [[], []];
      });
      setupAdapterWithPool(a, [poolConn]);

      await expect(
        a.query('SELECT 1', [], undefined, undefined, undefined, undefined, undefined, {
          readOnly: true
        })
      ).rejects.toThrow('denied');
      expect(poolConn.destroy).toHaveBeenCalled();
      expect(poolConn.release).not.toHaveBeenCalled();
    });

    it('falls back to tx_read_only on servers that do not know transaction_read_only', async () => {
      const a = new MySQLAdapter();
      const poolConn = createMockConnection(311);
      const executedSql: string[] = [];
      poolConn.conn.query.mockImplementation(async (sql: string) => {
        executedSql.push(sql);
        if (sql.includes('@@session.transaction_read_only')) {
          throw Object.assign(new Error('Unknown system variable'), {
            errno: 1193,
            code: 'ER_UNKNOWN_SYSTEM_VARIABLE'
          });
        }
        return sql.includes('@@session.tx_read_only') ? [[{ ro: 0 }], []] : [[], []];
      });
      setupAdapterWithPool(a, [poolConn]);

      const p = a.query('SELECT 1', [], undefined, undefined, undefined, undefined, undefined, {
        readOnly: true
      });
      await new Promise(resolve => setImmediate(resolve));
      pushRow(poolConn, { val: 1 });
      poolConn.stream.push(null);
      await p;

      expect(executedSql.slice(0, 3)).toEqual([
        'SELECT @@session.transaction_read_only AS ro',
        'SELECT @@session.tx_read_only AS ro',
        'SET SESSION TRANSACTION READ ONLY'
      ]);
      expect(poolConn.release).toHaveBeenCalled();
    });
  });
});

describe('MySQLAdapter executeOnConnection when the socket dies mid-statement', () => {
  // A statement bigger than the server's max_allowed_packet makes the server close the socket while it is still being
  // sent. mysql2 then emits EPIPE on the connection only: the query and its stream never settle (found by the Backup UAT).
  function connectionThatDies(event: 'error' | 'close') {
    const socket = new EventEmitter();
    const rawConn = Object.assign(new EventEmitter(), { stream: socket, query: {} as unknown });
    const queryEmitter = Object.assign(new EventEmitter(), {
      stream: () => new Readable({ objectMode: true, read() {} })
    });
    rawConn.query = () => queryEmitter;
    const conn = {
      threadId: 7,
      connection: rawConn,
      query: vi.fn(),
      release: vi.fn(),
      destroy: vi.fn()
    };
    const die = () =>
      event === 'error'
        ? rawConn.emit(
            'error',
            Object.assign(new Error('write EPIPE'), { code: 'EPIPE', fatal: true })
          )
        : socket.emit('close');
    return { conn, rawConn, socket, die };
  }

  it.each(['error', 'close'] as const)('rejects on the %s of the connection', async event => {
    const a = new MySQLAdapter();
    const { conn, rawConn, socket, die } = connectionThatDies(event);
    const pending = a['executeOnConnection'](asPoolConnection(conn), 'INSERT INTO t VALUES (1)');
    die();
    await expect(pending).rejects.toThrow(event === 'error' ? /EPIPE/ : /Connection lost/);
    // Listeners are removed once it has settled, so a long-lived pooled connection does not collect them.
    expect(rawConn.listenerCount('error')).toBe(0);
    expect(socket.listenerCount('close')).toBe(0);
  });

  it('does not leave listeners behind after a normal result', async () => {
    const a = new MySQLAdapter();
    const socket = new EventEmitter();
    const rawConn = Object.assign(new EventEmitter(), { stream: socket, query: {} as unknown });
    const stream = new Readable({ objectMode: true, read() {} });
    const queryEmitter = Object.assign(new EventEmitter(), { stream: () => stream });
    rawConn.query = () => queryEmitter;
    const conn = {
      threadId: 8,
      connection: rawConn,
      query: vi.fn(),
      release: vi.fn(),
      destroy: vi.fn()
    };
    const pending = a['executeOnConnection'](asPoolConnection(conn), 'SELECT 1');
    stream.push(null);
    await pending;
    expect(rawConn.listenerCount('error')).toBe(0);
    expect(socket.listenerCount('close')).toBe(0);
  });
});

describe('MySQLAdapter.beginReadSnapshot', () => {
  it('drops ANSI_QUOTES from the session before it reads definitions, so SHOW CREATE quotes with backticks', async () => {
    const a = new MySQLAdapter();
    const seen: string[] = [];
    const conn = {
      query: vi.fn(async (sql: string) => {
        seen.push(sql);
        return [[], []];
      }),
      release: vi.fn(),
      destroy: vi.fn()
    };
    a.pool = asPool({ getConnection: vi.fn(async () => conn) });
    a.config = baseConfig();
    const { snapshotId } = await a.beginReadSnapshot('shop');
    expect(seen.indexOf(MYSQL_SNAPSHOT_SQL_MODE)).toBeGreaterThan(-1);
    expect(seen.indexOf(MYSQL_SNAPSHOT_SQL_MODE)).toBeLessThan(
      seen.findIndex(sql => /START TRANSACTION/.test(sql))
    );
    expect(MYSQL_SNAPSHOT_SQL_MODE).toMatch(/ANSI_QUOTES/);
    expect(MYSQL_SNAPSHOT_SQL_MODE).toMatch(/,ANSI,/);
    await a.endReadSnapshot(snapshotId);
  });
});
