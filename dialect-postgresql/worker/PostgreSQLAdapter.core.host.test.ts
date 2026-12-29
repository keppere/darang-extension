import { describe, it, expect, vi } from 'vitest';
import * as fs from 'fs';

vi.mock('fs', async importOriginal => {
  const actual = await importOriginal<typeof fs>();
  return {
    ...actual,
    readFileSync: vi.fn((...args: Parameters<typeof actual.readFileSync>) =>
      actual.readFileSync(...args)
    )
  };
});
import type { Client, Pool, PoolClient, Query } from 'pg';
import type { ConnectionOptions, PeerCertificate } from 'tls';
import type { ConnectionConfig } from '@shared/types/connection.types';
import {
  PostgreSQLAdapterCore,
  buildPgSessionOptions,
  buildSslOptions,
  enrichPgError,
  statementTimeoutMs,
  isCursorSupported
} from './PostgreSQLAdapter.core';

/** The SQL text of a `client.query(...)` call: a plain string, or a `{ text }` config (never a `Query` instance). */
const sqlText = (q: unknown): string | undefined => {
  if (typeof q === 'string') return q;
  if (typeof q !== 'object' || q === null) return undefined;
  const { text, submit } = q as { text?: unknown; submit?: unknown };
  return typeof text === 'string' && typeof submit !== 'function' ? text : undefined;
};

type FakeFn = (...args: never[]) => unknown;

/** The slice of a pg client / pool the adapter touches; one assertion each turns it into the real type. */
interface FakePgClient {
  processID?: number;
  release: FakeFn;
  on: FakeFn;
  removeListener: FakeFn;
  query: FakeFn;
}
interface FakePgPool {
  connect: FakeFn;
}
interface FakeAdminClient {
  connect: FakeFn;
  query: FakeFn;
  end: FakeFn;
}

/** What the adapter hands to `client.query`: SQL text, or a streamed `Query` (an emitter carrying `text`). */
type QueryCall = string | (Query & { text: string });

const asPoolClient = (fake: FakePgClient): PoolClient => fake as PoolClient;
const asPool = (fake: FakePgPool): Pool => fake as Pool;
const asAdminClient = (fake: FakeAdminClient): Client => fake as Client;

describe('enrichPgError', () => {
  it('appends SQLSTATE and the DETAIL / HINT / CONTEXT block to the message', () => {
    const err = Object.assign(
      new Error('insert or update on table "orders" violates foreign key'),
      {
        code: '23503',
        detail: 'Key (customer_id)=(99) is not present in table "customers".',
        hint: 'Add the customer first.',
        where: 'SQL statement "INSERT INTO orders ..."'
      }
    );

    const out = enrichPgError(err) as Error;

    expect(out.message).toContain('(SQLSTATE 23503)');
    expect(out.message).toContain('DETAIL:  Key (customer_id)=(99)');
    expect(out.message).toContain('HINT:  Add the customer first.');
    expect(out.message).toContain('CONTEXT:  SQL statement');
  });

  it('preserves .code and .position for downstream consumers', () => {
    const err = Object.assign(new Error('syntax error at or near "SELCT"'), {
      code: '42601',
      position: '1'
    });

    const out = enrichPgError(err) as { code?: string; position?: string };

    expect(out.code).toBe('42601');
    expect(out.position).toBe('1');
  });

  it('is idempotent and leaves a bare error untouched', () => {
    const plain = new Error('boom');
    expect((enrichPgError(plain) as Error).message).toBe('boom');

    const withCode = Object.assign(new Error('nope'), { code: '42P01' });
    const once = (enrichPgError(withCode) as Error).message;
    const twice = (enrichPgError(withCode) as Error).message;
    expect(once).toBe(twice);
  });
});

describe('buildPgSessionOptions', () => {
  const cfg = (over: Partial<ConnectionConfig> = {}) =>
    ({
      id: 'c',
      name: 'c',
      dialect: 'postgresql',
      host: 'h',
      port: 5432,
      user: 'u',
      ...over
    }) as ConnectionConfig;

  it('keeps the 10 s connect timeout by default and converts a configured one to ms', () => {
    expect(buildPgSessionOptions(cfg())).toEqual({ connectionTimeoutMillis: 10000 });
    expect(buildPgSessionOptions(cfg({ connectTimeoutSec: 3 })).connectionTimeoutMillis).toBe(3000);
  });

  it('passes the application name through', () => {
    expect(
      buildPgSessionOptions(cfg({ pgOptions: { applicationName: 'Darang' } })).application_name
    ).toBe('Darang');
  });

  it('sends search_path in the startup options with spaces and backslashes escaped', () => {
    expect(
      buildPgSessionOptions(cfg({ pgOptions: { searchPath: '"$user", public' } })).options
    ).toBe('-c search_path="$user",\\ public');
    // A second -c can't get in: the space before it is escaped, so it's all one value.
    expect(
      buildPgSessionOptions(cfg({ pgOptions: { searchPath: 'a -c statement_timeout=0' } })).options
    ).toBe('-c search_path=a\\ -c\\ statement_timeout=0');
    expect(buildPgSessionOptions(cfg({ pgOptions: { searchPath: 'a\\b' } })).options).toBe(
      '-c search_path=a\\\\b'
    );
  });

  it('refuses control characters in the search path', () => {
    expect(() => buildPgSessionOptions(cfg({ pgOptions: { searchPath: 'a\nb' } }))).toThrow(
      /control characters/
    );
  });

  it('leaves the statement timeout out of the pool options', () => {
    const opts = buildPgSessionOptions(cfg({ pgOptions: { statementTimeoutSec: 30 } }));
    expect(opts).not.toHaveProperty('statement_timeout');
    expect(statementTimeoutMs(cfg({ pgOptions: { statementTimeoutSec: 30 } }))).toBe(30000);
    expect(statementTimeoutMs(cfg())).toBe(0);
  });
});

describe('isCursorSupported', () => {
  it('detects SELECT, WITH, VALUES, TABLE (not EXPLAIN) with comments and whitespace', () => {
    expect(isCursorSupported('SELECT * FROM t')).toBe(true);
    expect(isCursorSupported('-- comment\nSELECT 1')).toBe(true);
    expect(isCursorSupported('/* block */ with cte as (select 1) select * from cte')).toBe(true);
    expect(isCursorSupported('(SELECT 1)')).toBe(true);
    expect(isCursorSupported('VALUES (1, 2)')).toBe(true);
    expect(isCursorSupported('table foo')).toBe(true);
    // EXPLAIN cannot be the body of a cursor
    expect(isCursorSupported('explain select 1')).toBe(false);
    expect(isCursorSupported('INSERT INTO t VALUES (1)')).toBe(false);
    expect(isCursorSupported('UPDATE t SET x = 1')).toBe(false);
  });
});

describe('PostgreSQLAdapterCore per-query cancel and row cap', () => {
  function setupFakeAdapter() {
    const adapter = new PostgreSQLAdapterCore();
    adapter.config = {
      id: 'test-conn',
      name: 'test',
      dialect: 'postgresql',
      host: '127.0.0.1',
      port: 5432,
      user: 'postgres',
      database: 'testdb'
    } as ConnectionConfig;
    adapter.currentDatabase = 'testdb';
    adapter.physicalDatabases.add('testdb');
    return adapter;
  }

  function createFakeClient(pid: number) {
    const listeners: Record<string, ((...args: unknown[]) => void)[]> = {};
    return {
      processID: pid,
      release: vi.fn(),
      getTransactionStatus: () => 'I',
      on: vi.fn((event: string, fn: (...args: unknown[]) => void) => {
        listeners[event] = listeners[event] || [];
        listeners[event].push(fn);
      }),
      removeListener: vi.fn((event: string, fn: (...args: unknown[]) => void) => {
        if (listeners[event]) {
          listeners[event] = listeners[event].filter(f => f !== fn);
        }
      }),
      query: vi.fn()
    };
  }

  it('two concurrent queries with ids a and b, cancelQuery(a) cancels only as pid', async () => {
    const adapter = setupFakeAdapter();
    const clientA = createFakeClient(1001);
    const clientB = createFakeClient(2002);

    let clientCount = 0;
    const fakePool = {
      connect: vi.fn().mockImplementation(async () => {
        clientCount++;
        return clientCount === 1 ? clientA : clientB;
      })
    };
    adapter.pools.set('testdb', asPool(fakePool));

    const fakeAdmin = {
      connect: vi.fn().mockResolvedValue(undefined),
      query: vi.fn().mockResolvedValue({ rows: [{ cancelled: true }] }),
      end: vi.fn().mockResolvedValue(undefined)
    };
    vi.spyOn(adapter, 'createAdminClient').mockReturnValue(asAdminClient(fakeAdmin));

    let finishA: (err: unknown) => void;
    const runningA = new Promise((_, reject) => {
      finishA = reject;
    });

    clientA.query.mockImplementation((q: QueryCall) => {
      if (typeof q === 'string') return Promise.resolve({ rows: [] });
      return runningA.catch(err => {
        q.emit('error', err);
      });
    });

    let finishB: () => void;
    const runningB = new Promise<void>(resolve => {
      finishB = resolve;
    });

    clientB.query.mockImplementation((q: QueryCall) => {
      if (typeof q === 'string') return Promise.resolve({ rows: [] });
      return runningB.then(() => {
        q.emit('row', ['b'], { fields: [{ name: 'val' }] });
        q.emit('end', { rowCount: 1, fields: [] });
      });
    });

    const promiseA = adapter.query(
      'SELECT pg_sleep(30)',
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { queryId: 'a' }
    );
    const promiseB = adapter.query(
      'SELECT 1',
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { queryId: 'b' }
    );

    await vi.waitFor(() => {
      expect(adapter.activeQueries.has('a')).toBe(true);
      expect(adapter.activeQueries.has('b')).toBe(true);
    });

    expect(adapter.activeQueries.get('a')?.pid).toBe(1001);
    expect(adapter.activeQueries.get('b')?.pid).toBe(2002);

    const cancelled = await adapter.cancelQuery('a');
    expect(cancelled).toBe(true);

    expect(fakeAdmin.query).toHaveBeenCalledWith(
      'SELECT pg_cancel_backend($1) AS cancelled',
      [1001]
    );
    expect(fakeAdmin.query).not.toHaveBeenCalledWith(
      'SELECT pg_cancel_backend($1) AS cancelled',
      [2002]
    );

    finishA!(
      Object.assign(new Error('canceling statement due to user request'), {
        code: '57014'
      })
    );

    await expect(promiseA).rejects.toMatchObject({ code: 'ECANCEL' });

    finishB!();
    const resB = await promiseB;
    expect(resB.rows).toEqual([{ val: 'b' }]);
  });

  it('unknown id and already-finished id resolve false', async () => {
    const adapter = setupFakeAdapter();
    const fakeAdmin = {
      connect: vi.fn().mockResolvedValue(undefined),
      query: vi.fn().mockResolvedValue({ rows: [] }),
      end: vi.fn().mockResolvedValue(undefined)
    };
    vi.spyOn(adapter, 'createAdminClient').mockReturnValue(asAdminClient(fakeAdmin));

    const resUnknown = await adapter.cancelQuery('does-not-exist');
    expect(resUnknown).toBe(false);
    expect(fakeAdmin.query).not.toHaveBeenCalled();

    const client = createFakeClient(3003);
    client.query.mockImplementation((q: QueryCall) => {
      if (typeof q === 'string') return Promise.resolve({ rows: [] });
      process.nextTick(() => {
        q.emit('end', { rowCount: 0, fields: [] });
      });
      return Promise.resolve();
    });
    adapter.pools.set('testdb', asPool({ connect: vi.fn().mockResolvedValue(client) }));

    await adapter.query('SELECT 1', [], undefined, undefined, undefined, undefined, undefined, {
      queryId: 'finished-query'
    });

    const resFinished = await adapter.cancelQuery('finished-query');
    expect(resFinished).toBe(false);
  });

  it('the record is gone after success, after error and after cancel', async () => {
    const adapter = setupFakeAdapter();

    // 1. Success path
    const clientSuccess = createFakeClient(4001);
    clientSuccess.query.mockImplementation((q: QueryCall) => {
      if (typeof q === 'string') return Promise.resolve({ rows: [] });
      process.nextTick(() => {
        q.emit('end', { rowCount: 0, fields: [] });
      });
      return Promise.resolve();
    });
    adapter.pools.set('testdb', asPool({ connect: vi.fn().mockResolvedValue(clientSuccess) }));

    await adapter.query('SELECT 1', [], undefined, undefined, undefined, undefined, undefined, {
      queryId: 'succ-id'
    });
    expect(adapter.activeQueries.has('succ-id')).toBe(false);

    // 2. Error path
    const clientError = createFakeClient(4002);
    clientError.query.mockImplementation((q: QueryCall) => {
      if (typeof q === 'string') return Promise.resolve({ rows: [] });
      process.nextTick(() => {
        q.emit(
          'error',
          Object.assign(new Error('relation "nope" does not exist'), { code: '42P01' })
        );
      });
      return Promise.resolve();
    });
    adapter.pools.set('testdb', asPool({ connect: vi.fn().mockResolvedValue(clientError) }));

    await expect(
      adapter.query(
        'SELECT * FROM nope',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        {
          queryId: 'err-id'
        }
      )
    ).rejects.toThrow();
    expect(adapter.activeQueries.has('err-id')).toBe(false);

    // 3. Cancel path
    const clientCancel = createFakeClient(4003);
    const fakeAdmin = {
      connect: vi.fn().mockResolvedValue(undefined),
      query: vi.fn().mockResolvedValue({ rows: [{ cancelled: true }] }),
      end: vi.fn().mockResolvedValue(undefined)
    };
    vi.spyOn(adapter, 'createAdminClient').mockReturnValue(asAdminClient(fakeAdmin));

    let cancelReject: (err: unknown) => void;
    const cancelPromise = new Promise((_, reject) => {
      cancelReject = reject;
    });
    clientCancel.query.mockImplementation((q: QueryCall) => {
      if (typeof q === 'string') return Promise.resolve({ rows: [] });
      return cancelPromise.catch(err => {
        q.emit('error', err);
      });
    });
    adapter.pools.set('testdb', asPool({ connect: vi.fn().mockResolvedValue(clientCancel) }));

    const qPromise = adapter.query(
      'SELECT pg_sleep(10)',
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        queryId: 'cancel-id'
      }
    );

    await vi.waitFor(() => {
      expect(adapter.activeQueries.has('cancel-id')).toBe(true);
    });

    await adapter.cancelQuery('cancel-id');
    cancelReject!(
      Object.assign(new Error('canceling statement due to user request'), { code: '57014' })
    );

    await expect(qPromise).rejects.toMatchObject({ code: 'ECANCEL' });
    expect(adapter.activeQueries.has('cancel-id')).toBe(false);
  });

  it('maxRows delivers exactly N rows, sets truncated, and closes the cursor', async () => {
    const adapter = setupFakeAdapter();
    const client = createFakeClient(5001);

    const executedQueries: string[] = [];
    client.query.mockImplementation((raw: QueryCall) => {
      const sql = sqlText(raw);
      if (typeof sql === 'string') {
        executedQueries.push(sql);
        if (sql.startsWith('FETCH FORWARD 4')) {
          return Promise.resolve({
            rows: [[1], [2], [3], [4]],
            fields: [{ name: 'id', dataTypeID: 23 }]
          });
        }
        return Promise.resolve({ rows: [], fields: [] });
      }
      return Promise.resolve({ rows: [], fields: [] });
    });
    adapter.pools.set('testdb', asPool({ connect: vi.fn().mockResolvedValue(client) }));

    const result = await adapter.query(
      'SELECT id FROM items',
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { maxRows: 3 }
    );

    expect(result.rows).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
    expect(result.rowCount).toBe(3);
    expect(result.truncated).toBe(true);
    expect(executedQueries.some(q => q.startsWith('CLOSE "darang_cur_'))).toBe(true);
    expect(executedQueries).toContain('COMMIT');
  });

  it('a statement that cannot be declared as a cursor falls back to the streamed path', async () => {
    const adapter = setupFakeAdapter();
    const client = createFakeClient(5003);
    const executed: string[] = [];
    client.query.mockImplementation((arg: unknown) => {
      if (typeof arg === 'string') {
        executed.push(arg);
        if (arg.startsWith('DECLARE')) {
          return Promise.reject(Object.assign(new Error('syntax error'), { code: '42601' }));
        }
        return Promise.resolve({ rows: [], fields: [] });
      }
      // the streamed path hands a pg Query object to client.query
      queueMicrotask(() => {
        const q = arg as {
          handleRowDescription?: unknown;
          emit?: (e: string, ...a: unknown[]) => void;
        };
        q.emit?.('end', { fields: [], rowCount: 0 });
      });
      return undefined;
    });
    adapter.pools.set('testdb', asPool({ connect: vi.fn().mockResolvedValue(client) }));

    await adapter.query(
      'WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d',
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        maxRows: 10
      }
    );

    expect(executed.some(q => q.startsWith('DECLARE'))).toBe(true);
    expect(executed).toContain('ROLLBACK');
    expect(executed).not.toContain('COMMIT');
  });

  it('a multi-statement script is never wrapped in a cursor (the rest would run outside it)', async () => {
    const adapter = setupFakeAdapter();
    const client = createFakeClient(5004);
    const executed: string[] = [];
    client.query.mockImplementation((arg: unknown) => {
      if (typeof arg === 'string') {
        executed.push(arg);
        return Promise.resolve({ rows: [], fields: [] });
      }
      queueMicrotask(() => {
        (arg as { emit?: (e: string, ...a: unknown[]) => void }).emit?.('end', {
          fields: [],
          rowCount: 0
        });
      });
      return undefined;
    });
    adapter.pools.set('testdb', asPool({ connect: vi.fn().mockResolvedValue(client) }));

    await adapter.query(
      'SELECT 1; UPDATE t SET x = 1;',
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        maxRows: 10
      }
    );

    expect(executed.some(q => q.startsWith('DECLARE'))).toBe(false);
    expect(isCursorSupported('SELECT 1; UPDATE t SET x = 1;')).toBe(false);
    expect(isCursorSupported('SELECT 1;')).toBe(true);
  });

  it('maxRows 0 is a cap, not "unlimited"', async () => {
    const adapter = setupFakeAdapter();
    const client = createFakeClient(5005);
    client.query.mockImplementation((raw: unknown) => {
      const sql = sqlText(raw);
      if (typeof sql === 'string' && sql.startsWith('FETCH FORWARD 1 ')) {
        return Promise.resolve({ rows: [[1]], fields: [{ name: 'id', dataTypeID: 23 }] });
      }
      return Promise.resolve({ rows: [], fields: [] });
    });
    adapter.pools.set('testdb', asPool({ connect: vi.fn().mockResolvedValue(client) }));

    const result = await adapter.query(
      'SELECT id FROM t',
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        maxRows: 0
      }
    );

    expect(result.rows).toEqual([]);
    expect(result.truncated).toBe(true);
  });

  it('maxRows equal to row count is not truncated', async () => {
    const adapter = setupFakeAdapter();
    const client = createFakeClient(5002);

    const executedQueries: string[] = [];
    client.query.mockImplementation((raw: QueryCall) => {
      const sql = sqlText(raw);
      if (typeof sql === 'string') {
        executedQueries.push(sql);
        if (sql.startsWith('FETCH FORWARD 4')) {
          return Promise.resolve({
            rows: [[1], [2], [3]],
            fields: [{ name: 'id', dataTypeID: 23 }]
          });
        }
        return Promise.resolve({ rows: [], fields: [] });
      }
      return Promise.resolve({ rows: [], fields: [] });
    });
    adapter.pools.set('testdb', asPool({ connect: vi.fn().mockResolvedValue(client) }));

    const result = await adapter.query(
      'SELECT id FROM items',
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { maxRows: 3 }
    );

    expect(result.rows).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
    expect(result.rowCount).toBe(3);
    expect(result.truncated).toBeUndefined();
    expect(executedQueries.some(q => q.startsWith('CLOSE "darang_cur_'))).toBe(true);
    expect(executedQueries).toContain('COMMIT');
  });

  it('runs on a pool-acquired client when background: true, bypassing activeTransaction', async () => {
    const adapter = setupFakeAdapter();
    const txClient = createFakeClient(9001);
    adapter.activeTransaction = asPoolClient(txClient);

    const poolClient = createFakeClient(9002);
    poolClient.query.mockImplementation((q: QueryCall) => {
      if (typeof q === 'string') return Promise.resolve({ rows: [] });
      process.nextTick(() => {
        q.emit('row', ['from-pool'], { fields: [{ name: 'val' }] });
        q.emit('end', { rowCount: 1, fields: [] });
      });
      return Promise.resolve();
    });

    const connectSpy = vi.fn().mockResolvedValue(poolClient);
    adapter.pools.set('testdb', asPool({ connect: connectSpy }));

    const res = await adapter.query(
      'SELECT val FROM t',
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { background: true }
    );

    expect(connectSpy).toHaveBeenCalled();
    expect(poolClient.query).toHaveBeenCalled();
    expect(txClient.query).not.toHaveBeenCalled();
    expect(adapter.activeTransaction).toBe(txClient);
    expect(poolClient.release).toHaveBeenCalled();
    expect(txClient.release).not.toHaveBeenCalled();
    expect(res.rows).toEqual([{ val: 'from-pool' }]);
  });

  it('still uses activeTransaction when background is not set (regression guard)', async () => {
    const adapter = setupFakeAdapter();
    const txClient = createFakeClient(9003);
    txClient.query.mockImplementation((q: QueryCall) => {
      if (typeof q === 'string') return Promise.resolve({ rows: [] });
      process.nextTick(() => {
        q.emit('row', ['from-tx'], { fields: [{ name: 'val' }] });
        q.emit('end', { rowCount: 1, fields: [] });
      });
      return Promise.resolve();
    });
    adapter.activeTransaction = asPoolClient(txClient);

    const poolClient = createFakeClient(9004);
    const connectSpy = vi.fn().mockResolvedValue(poolClient);
    adapter.pools.set('testdb', asPool({ connect: connectSpy }));

    const res = await adapter.query('SELECT val FROM t');

    expect(connectSpy).not.toHaveBeenCalled();
    expect(poolClient.query).not.toHaveBeenCalled();
    expect(txClient.query).toHaveBeenCalled();
    expect(adapter.activeTransaction).toBe(txClient);
    expect(txClient.release).not.toHaveBeenCalled();
    expect(res.rows).toEqual([{ val: 'from-tx' }]);
  });
});

/** The TLS options `buildSslOptions` returns for a config that has an `sslConfig`. */
function sslObject(config: ConnectionConfig): ConnectionOptions {
  const options = buildSslOptions(config);
  if (typeof options !== 'object') throw new Error('expected TLS options');
  return options;
}

describe('buildSslOptions', () => {
  const cfg = (over: Partial<ConnectionConfig> = {}) =>
    ({
      id: 'c',
      name: 'c',
      dialect: 'postgresql',
      host: 'h',
      port: 5432,
      user: 'u',
      ...over
    }) as ConnectionConfig;

  it('returns undefined when mode is disable', () => {
    expect(buildSslOptions(cfg({ sslConfig: { mode: 'disable' } }))).toBeUndefined();
  });

  it('returns rejectUnauthorized: false when mode is require', () => {
    expect(buildSslOptions(cfg({ sslConfig: { mode: 'require' } }))).toEqual({
      rejectUnauthorized: false
    });
  });

  it('returns rejectUnauthorized: true and checkServerIdentity returning undefined when mode is verify-ca', () => {
    const opts = sslObject(cfg({ sslConfig: { mode: 'verify-ca' } }));
    expect(opts.rejectUnauthorized).toBe(true);
    expect(typeof opts.checkServerIdentity).toBe('function');
    const cert = {} as PeerCertificate;
    expect(opts.checkServerIdentity?.('db.internal', cert)).toBeUndefined();
    expect(opts.checkServerIdentity?.('anything.else', cert)).toBeUndefined();
  });

  it('returns rejectUnauthorized: true and checkServerIdentity undefined when mode is verify-full', () => {
    const opts = sslObject(cfg({ sslConfig: { mode: 'verify-full' } }));
    expect(opts.rejectUnauthorized).toBe(true);
    expect(opts.checkServerIdentity).toBeUndefined();
  });

  it('copies tlsServername to servername', () => {
    const opts = sslObject(
      cfg({
        tlsServername: 'db.example.internal',
        sslConfig: { mode: 'verify-full' }
      })
    );
    expect(opts.servername).toBe('db.example.internal');
  });

  it('reads certificate files from disk via fs.readFileSync', () => {
    const mock = vi
      .mocked(fs.readFileSync)
      .mockImplementation((p: fs.PathOrFileDescriptor) => `content-of-${p}`);
    try {
      const opts = sslObject(
        cfg({
          sslConfig: {
            mode: 'verify-full',
            caCertPath: '/etc/ssl/ca.pem',
            clientCertPath: '/etc/ssl/client.pem',
            clientKeyPath: '/etc/ssl/client.key'
          }
        })
      );
      expect(opts.ca).toBe('content-of-/etc/ssl/ca.pem');
      expect(opts.cert).toBe('content-of-/etc/ssl/client.pem');
      expect(opts.key).toBe('content-of-/etc/ssl/client.key');
      expect(mock).toHaveBeenCalledTimes(3);
    } finally {
      mock.mockReset();
    }
  });

  it('throws "Failed to read SSL certificate file" when reading a cert file fails', () => {
    const mock = vi.mocked(fs.readFileSync).mockImplementation(() => {
      throw new Error('ENOENT: no such file or directory');
    });
    try {
      expect(() =>
        buildSslOptions(
          cfg({
            sslConfig: {
              mode: 'verify-ca',
              caCertPath: '/nonexistent/ca.pem'
            }
          })
        )
      ).toThrow(/Failed to read SSL certificate file: ENOENT: no such file or directory/);
    } finally {
      mock.mockReset();
    }
  });

  it('handles legacy config.ssl boolean when sslConfig is absent', () => {
    expect(buildSslOptions(cfg({ ssl: true }))).toEqual({ rejectUnauthorized: false });
    expect(buildSslOptions(cfg({ ssl: false }))).toBeUndefined();
    expect(buildSslOptions(cfg())).toBeUndefined();
  });
});

describe('PostgreSQLAdapterCore readOnly execution', () => {
  function setupFakeAdapter() {
    const adapter = new PostgreSQLAdapterCore();
    adapter.config = {
      id: 'test-conn',
      name: 'test',
      dialect: 'postgresql',
      host: '127.0.0.1',
      port: 5432,
      user: 'postgres',
      database: 'testdb'
    } as ConnectionConfig;
    adapter.currentDatabase = 'testdb';
    adapter.physicalDatabases.add('testdb');
    return adapter;
  }

  function createFakeClient(pid: number) {
    const listeners: Record<string, ((...args: unknown[]) => void)[]> = {};
    return {
      processID: pid,
      release: vi.fn(),
      getTransactionStatus: () => 'I',
      on: vi.fn((event: string, fn: (...args: unknown[]) => void) => {
        listeners[event] = listeners[event] || [];
        listeners[event].push(fn);
      }),
      removeListener: vi.fn((event: string, fn: (...args: unknown[]) => void) => {
        if (listeners[event]) {
          listeners[event] = listeners[event].filter(f => f !== fn);
        }
      }),
      query: vi.fn()
    };
  }

  it('executes exact statement order: BEGIN READ ONLY, SELECT 1, user SQL, ROLLBACK, DISCARD ALL, and releases normally', async () => {
    const adapter = setupFakeAdapter();
    const txClient = createFakeClient(9101);
    adapter.activeTransaction = asPoolClient(txClient);

    const poolClient = createFakeClient(9102);
    const executedSql: string[] = [];

    poolClient.query.mockImplementation((q: QueryCall) => {
      if (typeof q === 'string') {
        executedSql.push(q);
        return Promise.resolve({ rows: [] });
      }
      executedSql.push(q.text);
      process.nextTick(() => {
        q.emit('row', ['safe-read'], { fields: [{ name: 'val' }] });
        q.emit('end', { rowCount: 1, fields: [] });
      });
      return Promise.resolve();
    });

    adapter.pools.set('testdb', asPool({ connect: vi.fn().mockResolvedValue(poolClient) }));

    const res = await adapter.query(
      'SELECT val FROM safe_table',
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { readOnly: true }
    );

    expect(executedSql).toEqual([
      'BEGIN READ ONLY',
      'SELECT 1',
      'SELECT val FROM safe_table',
      'ROLLBACK',
      'DISCARD ALL'
    ]);
    expect(res.rows).toEqual([{ val: 'safe-read' }]);
    expect(adapter.activeTransaction).toBe(txClient);
    expect(txClient.query).not.toHaveBeenCalled();
    expect(poolClient.release).toHaveBeenCalledWith(undefined);
    expect(poolClient.release).not.toHaveBeenCalledWith(true);
  });

  it('destroys connection (release(true)) and leaves activeTransaction untouched when statement fails', async () => {
    const adapter = setupFakeAdapter();
    const txClient = createFakeClient(9103);
    adapter.activeTransaction = asPoolClient(txClient);

    const poolClient = createFakeClient(9104);
    const executedSql: string[] = [];

    poolClient.query.mockImplementation((q: QueryCall) => {
      if (typeof q === 'string') {
        executedSql.push(q);
        return Promise.resolve({ rows: [] });
      }
      executedSql.push(q.text);
      process.nextTick(() => {
        const err = Object.assign(new Error('cannot execute INSERT in a read-only transaction'), {
          code: '25006'
        });
        q.emit('error', err);
      });
      return Promise.resolve();
    });

    adapter.pools.set('testdb', asPool({ connect: vi.fn().mockResolvedValue(poolClient) }));

    await expect(
      adapter.query(
        'INSERT INTO t VALUES (1)',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { readOnly: true }
      )
    ).rejects.toMatchObject({ code: '25006' });

    expect(executedSql).toEqual([
      'BEGIN READ ONLY',
      'SELECT 1',
      'INSERT INTO t VALUES (1)',
      'ROLLBACK',
      'DISCARD ALL'
    ]);
    expect(poolClient.release).toHaveBeenCalledWith(true);
    expect(adapter.activeTransaction).toBe(txClient);
    expect(txClient.query).not.toHaveBeenCalled();
  });

  it('destroys connection (release(true)) when ROLLBACK fails', async () => {
    const adapter = setupFakeAdapter();
    const poolClient = createFakeClient(9105);

    poolClient.query.mockImplementation((q: QueryCall) => {
      if (typeof q === 'string') {
        if (q === 'ROLLBACK') {
          return Promise.reject(new Error('connection reset during rollback'));
        }
        return Promise.resolve({ rows: [] });
      }
      process.nextTick(() => {
        q.emit('row', [1], { fields: [{ name: 'val' }] });
        q.emit('end', { rowCount: 1, fields: [] });
      });
      return Promise.resolve();
    });

    adapter.pools.set('testdb', asPool({ connect: vi.fn().mockResolvedValue(poolClient) }));

    await adapter.query('SELECT 1', [], undefined, undefined, undefined, undefined, undefined, {
      readOnly: true
    });

    expect(poolClient.release).toHaveBeenCalledWith(true);
  });

  it('destroys connection (release(true)) when DISCARD ALL fails', async () => {
    const adapter = setupFakeAdapter();
    const poolClient = createFakeClient(9106);

    poolClient.query.mockImplementation((q: QueryCall) => {
      if (typeof q === 'string') {
        if (q === 'DISCARD ALL') {
          return Promise.reject(new Error('discard failed'));
        }
        return Promise.resolve({ rows: [] });
      }
      process.nextTick(() => {
        q.emit('row', [1], { fields: [{ name: 'val' }] });
        q.emit('end', { rowCount: 1, fields: [] });
      });
      return Promise.resolve();
    });

    adapter.pools.set('testdb', asPool({ connect: vi.fn().mockResolvedValue(poolClient) }));

    await adapter.query('SELECT 1', [], undefined, undefined, undefined, undefined, undefined, {
      readOnly: true
    });

    expect(poolClient.release).toHaveBeenCalledWith(true);
  });

  it('destroys connection on cancelled query and sets ECANCEL', async () => {
    const adapter = setupFakeAdapter();
    const poolClient = createFakeClient(9107);

    const fakeAdmin = {
      connect: vi.fn().mockResolvedValue(undefined),
      query: vi.fn().mockResolvedValue({ rows: [{ cancelled: true }] }),
      end: vi.fn().mockResolvedValue(undefined)
    };
    vi.spyOn(adapter, 'createAdminClient').mockReturnValue(asAdminClient(fakeAdmin));

    let finishQuery: (err: unknown) => void;
    const running = new Promise((_, reject) => {
      finishQuery = reject;
    });

    poolClient.query.mockImplementation((q: QueryCall) => {
      if (typeof q === 'string') return Promise.resolve({ rows: [] });
      return running.catch(err => {
        q.emit('error', err);
      });
    });

    adapter.pools.set('testdb', asPool({ connect: vi.fn().mockResolvedValue(poolClient) }));

    const promise = adapter.query(
      'SELECT pg_sleep(10)',
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { readOnly: true, queryId: 'ro-cancel' }
    );

    await vi.waitFor(() => {
      expect(adapter.activeQueries.has('ro-cancel')).toBe(true);
    });

    const cancelled = await adapter.cancelQuery('ro-cancel');
    expect(cancelled).toBe(true);

    finishQuery!(
      Object.assign(new Error('canceling statement due to user request'), {
        code: '57014'
      })
    );

    await expect(promise).rejects.toMatchObject({ code: 'ECANCEL' });
    expect(poolClient.release).toHaveBeenCalledWith(true);
    expect(adapter.activeQueries.has('ro-cancel')).toBe(false);
  });

  it('reuses read-only transaction for cursor without nested BEGIN or COMMIT', async () => {
    const adapter = setupFakeAdapter();
    const poolClient = createFakeClient(9108);

    const executedSql: string[] = [];
    poolClient.query.mockImplementation((raw: QueryCall) => {
      const q = sqlText(raw);
      if (typeof q === 'string') {
        executedSql.push(q);
        if (q.startsWith('FETCH FORWARD 4')) {
          return Promise.resolve({
            rows: [[1], [2], [3]],
            fields: [{ name: 'id', dataTypeID: 23 }]
          });
        }
        return Promise.resolve({ rows: [], fields: [] });
      }
      return Promise.resolve({ rows: [], fields: [] });
    });

    adapter.pools.set('testdb', asPool({ connect: vi.fn().mockResolvedValue(poolClient) }));

    const result = await adapter.query(
      'SELECT id FROM items',
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { readOnly: true, maxRows: 3 }
    );

    expect(result.rows).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
    expect(result.rowCount).toBe(3);
    // BEGIN READ ONLY should be present, but NOT a nested plain 'BEGIN'
    expect(executedSql).toContain('BEGIN READ ONLY');
    expect(executedSql).not.toContain('BEGIN');
    // COMMIT must NOT be called; cursor is closed then outer block calls ROLLBACK and DISCARD ALL
    expect(executedSql).not.toContain('COMMIT');
    expect(executedSql.some(q => q.startsWith('CLOSE "darang_cur_'))).toBe(true);
    expect(executedSql).toContain('ROLLBACK');
    expect(executedSql).toContain('DISCARD ALL');
    expect(poolClient.release).toHaveBeenCalledWith(undefined);
  });

  it('re-issues BEGIN READ ONLY, SELECT 1 and the SET LOCALs after a declined cursor', async () => {
    const adapter = setupFakeAdapter();
    const poolClient = createFakeClient(9109);

    const executedSql: string[] = [];
    poolClient.query.mockImplementation((raw: QueryCall) => {
      const q = sqlText(raw);
      if (typeof q === 'string') {
        executedSql.push(q);
        if (q.startsWith('DECLARE')) {
          return Promise.reject(Object.assign(new Error('cannot declare'), { code: '42601' }));
        }
        return Promise.resolve({ rows: [], fields: [] });
      }
      process.nextTick(() => {
        if (typeof raw !== 'string') raw.emit('end', { rowCount: 0, fields: [] });
      });
      return Promise.resolve();
    });
    adapter.pools.set('testdb', asPool({ connect: vi.fn().mockResolvedValue(poolClient) }));

    await adapter.query(
      'SELECT id FROM items',
      [],
      'testdb::sch',
      undefined,
      undefined,
      undefined,
      undefined,
      { readOnly: true, maxRows: 3 }
    );

    const setup = (from: number) =>
      executedSql.slice(from, from + 3).map(q => q.replace(/ = \d+$/, ' = N'));
    const first = executedSql.indexOf('BEGIN READ ONLY');
    const second = executedSql.indexOf('BEGIN READ ONLY', first + 1);
    expect(first).toBeGreaterThanOrEqual(0);
    expect(second).toBeGreaterThan(first);
    expect(executedSql[executedSql.findIndex(q => q.startsWith('DECLARE')) + 1]).toBe('ROLLBACK');
    // Same preamble both times: the timeout and search_path lived in the aborted transaction.
    const searchPath = executedSql.filter(q => q.startsWith('SET LOCAL search_path'));
    expect(searchPath).toHaveLength(2);
    expect(executedSql[second + 1]).toBe('SELECT 1');
    expect(setup(second)[2]).toBe(setup(first)[2]);
  });
});
