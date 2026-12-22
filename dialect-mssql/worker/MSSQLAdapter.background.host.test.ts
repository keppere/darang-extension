import { describe, it, expect, vi } from 'vitest';
import type { EventEmitter } from 'events';
import type { Connection, Request } from 'tedious';
import { Pool } from 'tarn';
import type { ConnectionConfig } from '@shared/types/connection.types';
import type { FieldInfo } from '@shared/types/query.types';
import type { QueryExecOptions } from '@host/worker/dialect';
import {
  BACKGROUND_LOCK_TIMEOUT_MS,
  MSSQLAdapterCore,
  type MssqlSession
} from './MSSQLAdapter.core';

const testConfig: ConnectionConfig = {
  id: 'mssql-bg-unit',
  name: 'MSSQL Background Unit',
  dialect: 'mssql',
  host: 'localhost',
  port: 1433,
  user: 'sa',
  database: 'testdb'
};

interface MockConn {
  conn: Connection;
  sqlBatches: string[];
  close: ReturnType<typeof vi.fn>;
  state: { name: string };
}

function createMockConn(onBatch?: (sql: string, req: Request, conn: MockConn) => void): MockConn {
  const sqlBatches: string[] = [];
  const state = { name: 'LoggedIn' };
  const close = vi.fn(() => {
    state.name = 'Final';
  });

  const mock: MockConn = {
    sqlBatches,
    close,
    state,
    conn: null as unknown as Connection
  };

  mock.conn = {
    inTransaction: false,
    state,
    close,
    on: vi.fn(),
    off: vi.fn(),
    execSqlBatch: vi.fn((req: Request) => {
      const sql = (req as unknown as { sqlTextOrProcedure: string }).sqlTextOrProcedure;
      sqlBatches.push(sql);
      if (onBatch) {
        onBatch(sql, req, mock);
        return;
      }
      (req as unknown as EventEmitter).emit('requestCompleted');
    })
  } as unknown as Connection;

  return mock;
}

class TestableMSSQLAdapter extends MSSQLAdapterCore {
  declare public config: ConnectionConfig | null;
  declare public internalTxConn: Connection | null;
  declare public internalTxDatabase: string | null;
  declare public metadataPools: Map<string, Pool<Connection>>;
  declare public taintedPoolConns: WeakSet<Connection>;

  public override getMetadataPool(database?: string): Pool<Connection> {
    return super.getMetadataPool(database);
  }

  public override executeOnConnection<T>(
    conn: Connection,
    sql: string,
    params: unknown[] | undefined,
    onRowBatch?: (rows: T[], set?: number) => void,
    onFields?: (fields: FieldInfo[], set?: number) => void,
    session?: MssqlSession,
    paramTypes?: (string | undefined)[],
    opts?: QueryExecOptions
  ) {
    return super.executeOnConnection<T>(
      conn,
      sql,
      params,
      onRowBatch,
      onFields,
      session,
      paramTypes,
      opts
    );
  }
}

describe('MSSQLAdapterCore — background & read-only pool routing', () => {
  it('routes opts.background and opts.readOnly off internalTxConn onto metadataPools with LOCK_TIMEOUT', async () => {
    for (const opts of [{ background: true }, { readOnly: true }] as const) {
      const adapter = new TestableMSSQLAdapter();
      adapter.config = testConfig;

      const txMock = createMockConn();
      const poolMock = createMockConn();
      adapter.internalTxConn = txMock.conn;
      adapter.internalTxDatabase = 'testdb';

      const pool = new Pool<Connection>({
        create: async () => poolMock.conn,
        destroy: async () => {},
        validate: conn => !adapter.taintedPoolConns.has(conn) && conn.state?.name === 'LoggedIn',
        min: 0,
        max: 1
      });
      adapter.metadataPools.set('testdb', pool);

      const executeSpy = vi.spyOn(adapter, 'executeOnConnection').mockResolvedValue({
        rows: [{ n: 0 }],
        fields: [],
        rowCount: 1,
        executionTimeMs: 1,
        sql: 'SELECT count(*) AS n FROM ct'
      });

      const res = await adapter.query(
        'SELECT count(*) AS n FROM ct',
        [],
        'testdb',
        undefined,
        undefined,
        undefined,
        undefined,
        opts
      );

      expect(res.rows).toEqual([{ n: 0 }]);
      expect(executeSpy).toHaveBeenCalledTimes(1);
      expect(executeSpy.mock.calls[0][0]).toBe(poolMock.conn);
      expect(poolMock.sqlBatches).toEqual([
        `SET LOCK_TIMEOUT ${BACKGROUND_LOCK_TIMEOUT_MS};`,
        'SET LOCK_TIMEOUT -1;'
      ]);
      expect(txMock.sqlBatches).toEqual([]);

      await pool.destroy();
    }
  });

  it('sends no LOCK_TIMEOUT for a background run when no transaction is open', async () => {
    const adapter = new TestableMSSQLAdapter();
    adapter.config = testConfig;
    const poolMock = createMockConn();
    const pool = new Pool<Connection>({
      create: async () => poolMock.conn,
      destroy: async () => {},
      validate: conn => conn.state?.name === 'LoggedIn',
      min: 0,
      max: 1
    });
    adapter.metadataPools.set('testdb', pool);
    vi.spyOn(adapter, 'executeOnConnection').mockResolvedValue({
      rows: [{ n: 0 }],
      fields: [],
      rowCount: 1,
      executionTimeMs: 1,
      sql: 'SELECT count(*) AS n FROM ct'
    });

    await adapter.query(
      'SELECT count(*) AS n FROM ct',
      [],
      'testdb',
      undefined,
      undefined,
      undefined,
      undefined,
      {
        background: true
      }
    );

    expect(poolMock.sqlBatches).toEqual([]);
    await pool.destroy();
  });

  it('keeps routing plain queries without background/readOnly onto internalTxConn without LOCK_TIMEOUT', async () => {
    const adapter = new TestableMSSQLAdapter();
    adapter.config = testConfig;

    const txMock = createMockConn();
    adapter.internalTxConn = txMock.conn;
    adapter.internalTxDatabase = 'testdb';

    const poolSpy = vi.spyOn(adapter, 'getMetadataPool');
    const executeSpy = vi.spyOn(adapter, 'executeOnConnection').mockResolvedValue({
      rows: [],
      fields: [],
      rowCount: 0,
      executionTimeMs: 1,
      sql: 'INSERT INTO ct VALUES (1)'
    });

    await adapter.query('INSERT INTO ct VALUES (1)', [], 'testdb');

    expect(poolSpy).not.toHaveBeenCalled();
    expect(executeSpy).toHaveBeenCalledTimes(1);
    expect(executeSpy.mock.calls[0][0]).toBe(txMock.conn);
    expect(txMock.sqlBatches).toEqual([]);
  });

  it('resets LOCK_TIMEOUT to -1 in finally even when the background query rejects', async () => {
    const adapter = new TestableMSSQLAdapter();
    adapter.config = testConfig;
    // A transaction bound to another database: background reads get the lock timeout.
    adapter.internalTxConn = createMockConn().conn;

    const poolMock = createMockConn();
    const pool = new Pool<Connection>({
      create: async () => poolMock.conn,
      destroy: async () => {},
      validate: conn => !adapter.taintedPoolConns.has(conn) && conn.state?.name === 'LoggedIn',
      min: 0,
      max: 1
    });
    adapter.metadataPools.set('testdb', pool);

    vi.spyOn(adapter, 'executeOnConnection').mockRejectedValue(
      Object.assign(new Error('Lock request time out period exceeded.'), { code: 'MSSQL_1222' })
    );

    await expect(
      adapter.query(
        'SELECT count(*) FROM ct',
        [],
        'testdb',
        undefined,
        undefined,
        undefined,
        undefined,
        { background: true }
      )
    ).rejects.toMatchObject({ code: 'MSSQL_1222' });

    expect(poolMock.sqlBatches).toEqual([
      `SET LOCK_TIMEOUT ${BACKGROUND_LOCK_TIMEOUT_MS};`,
      'SET LOCK_TIMEOUT -1;'
    ]);
    expect(poolMock.close).not.toHaveBeenCalled();
    expect(adapter.taintedPoolConns.has(poolMock.conn)).toBe(false);

    await pool.destroy();
  });

  it('closes and evicts the pooled connection if resetting LOCK_TIMEOUT to -1 fails', async () => {
    const adapter = new TestableMSSQLAdapter();
    adapter.config = testConfig;
    // A transaction bound to another database: background reads get the lock timeout.
    adapter.internalTxConn = createMockConn().conn;

    const firstMock = createMockConn((sql, req) => {
      if (sql === 'SET LOCK_TIMEOUT -1;') {
        (req as unknown as EventEmitter).emit('error', new Error('Connection closed'));
      }
      (req as unknown as EventEmitter).emit('requestCompleted');
    });
    const secondMock = createMockConn();
    const created = [firstMock.conn, secondMock.conn];
    const destroyed: Connection[] = [];

    const pool = new Pool<Connection>({
      create: async () => created.shift()!,
      destroy: async conn => {
        destroyed.push(conn);
      },
      validate: conn => !adapter.taintedPoolConns.has(conn) && conn.state?.name === 'LoggedIn',
      min: 0,
      max: 1
    });
    adapter.metadataPools.set('testdb', pool);

    const executeSpy = vi.spyOn(adapter, 'executeOnConnection').mockResolvedValue({
      rows: [{ ok: 1 }],
      fields: [],
      rowCount: 1,
      executionTimeMs: 1,
      sql: 'SELECT 1'
    });

    await adapter.query('SELECT 1', [], 'testdb', undefined, undefined, undefined, undefined, {
      background: true
    });

    expect(firstMock.close).toHaveBeenCalledTimes(1);
    expect(adapter.taintedPoolConns.has(firstMock.conn)).toBe(true);

    // Next pooled query must discard the tainted connection and acquire a fresh one.
    await adapter.query('SELECT 2', [], 'testdb');
    expect(destroyed).toContain(firstMock.conn);
    expect(executeSpy.mock.calls[1][0]).toBe(secondMock.conn);

    await pool.destroy();
  });

  it('destroys metadata pools and closes internalTxConn on disconnect', async () => {
    const adapter = new TestableMSSQLAdapter();
    adapter.config = testConfig;

    const txMock = createMockConn();
    const poolMock = createMockConn();
    const destroyed: Connection[] = [];

    adapter.internalTxConn = txMock.conn;
    adapter.internalTxDatabase = 'testdb';

    const pool = new Pool<Connection>({
      create: async () => poolMock.conn,
      destroy: async conn => {
        conn.close();
        destroyed.push(conn);
      },
      validate: conn => !adapter.taintedPoolConns.has(conn) && conn.state?.name === 'LoggedIn',
      min: 0,
      max: 1
    });
    adapter.metadataPools.set('testdb', pool);

    vi.spyOn(adapter, 'executeOnConnection').mockResolvedValue({
      rows: [],
      fields: [],
      rowCount: 0,
      executionTimeMs: 1,
      sql: 'SELECT 1'
    });

    await adapter.query('SELECT 1', [], 'testdb', undefined, undefined, undefined, undefined, {
      background: true
    });

    await adapter.disconnect();
    expect(destroyed).toContain(poolMock.conn);
    expect(poolMock.close).toHaveBeenCalled();
    expect(txMock.close).toHaveBeenCalled();
    expect(adapter.metadataPools.size).toBe(0);
    expect(adapter.internalTxConn).toBeNull();
  });
});
