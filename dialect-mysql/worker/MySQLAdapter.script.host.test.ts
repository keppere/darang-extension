import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'events';
import { Readable } from 'stream';
import type { Pool, PoolConnection } from 'mysql2/promise';
import { MySQLAdapter } from './MySQLAdapter';
import type { ConnectionConfig } from '@shared/types/connection.types';
import type { FieldInfo } from '@shared/types/query.types';

const asPool = (fake: object): Pool => fake as Pool;
const asPoolConnection = (fake: object): PoolConnection => fake as PoolConnection;

const baseConfig = (): ConnectionConfig =>
  ({
    id: '1',
    name: 'c',
    dialect: 'mysql',
    host: 'h',
    port: 3306,
    user: 'u'
  }) as ConnectionConfig;

interface QueuedStatement {
  sql: string;
  emit: (emitter: EventEmitter, stream: Readable) => void;
}

function createScriptConnection(threadId: number, handlers: QueuedStatement['emit'][]) {
  const executedSql: string[] = [];
  const useQueries: string[] = [];
  let idx = 0;

  const rawConn = {
    query: vi.fn((arg: string | { sql: string }) => {
      const sql = typeof arg === 'string' ? arg : arg.sql;
      executedSql.push(sql);
      const stream = new Readable({ objectMode: true, read() {} });
      const emitter = Object.assign(new EventEmitter(), { stream: vi.fn(() => stream) });
      const handler = handlers[idx++];
      if (handler) {
        queueMicrotask(() => handler(emitter, stream));
      }
      return emitter;
    })
  };

  const release = vi.fn();
  const destroy = vi.fn();
  const conn = {
    threadId,
    connection: rawConn,
    release,
    destroy,
    query: vi.fn(async (sql: string) => {
      useQueries.push(sql);
      return [[], []];
    })
  };

  return { conn, rawConn, executedSql, useQueries, release, destroy };
}

function setupPool(adapter: MySQLAdapter, conn: ReturnType<typeof createScriptConnection>['conn']) {
  const getConnection = vi.fn(async () => asPoolConnection(conn));
  adapter.pool = asPool({ getConnection });
  adapter.config = baseConfig();
  return getConnection;
}

function okPacket(affectedRows: number, insertId = 0) {
  return Object.assign(Object.create({ constructor: { name: 'OkPacket' } }), {
    affectedRows,
    insertId
  });
}

describe('MySQLAdapter multi-statement script execution', () => {
  it('runs a script on one connection and returns only its last result', async () => {
    const adapter = new MySQLAdapter();
    const mock = createScriptConnection(501, [
      (_e, s) => {
        s.push(okPacket(0));
        s.push(null);
      },
      (_e, s) => {
        s.push(okPacket(2));
        s.push(null);
      },
      (e, s) => {
        e.emit('fields', [{ name: 'a', type: 3, flags: 1 }]);
        s.push({ a: 1 });
        s.push({ a: 2 });
        s.push(null);
      }
    ]);
    const getConnection = setupPool(adapter, mock.conn);

    const script =
      'CREATE TABLE ct(a INT); INSERT INTO ct VALUES (1), (2); SELECT a FROM ct ORDER BY a;';
    const res = await adapter.query<{ a: number }>(script, [], 'mydb');

    expect(getConnection).toHaveBeenCalledTimes(1);
    expect(mock.useQueries).toEqual(['USE `mydb`']);
    expect(mock.executedSql).toEqual([
      'CREATE TABLE ct(a INT)',
      'INSERT INTO ct VALUES (1), (2)',
      'SELECT a FROM ct ORDER BY a'
    ]);
    expect(res.rows).toEqual([{ a: 1 }, { a: 2 }]);
    expect(res.fields.map(f => f.name)).toEqual(['a']);
    expect(res.affectedRows).toBe(2);
    expect(res.rowCount).toBe(2);
    expect(res.sql).toBe(script);
    expect(mock.release).toHaveBeenCalledTimes(1);
    expect(mock.destroy).not.toHaveBeenCalled();
  });

  it('delivers onFields, onRowBatch, and maxRows only for the final statement', async () => {
    const adapter = new MySQLAdapter();
    const mock = createScriptConnection(502, [
      (e, s) => {
        e.emit('fields', [{ name: 'ignored', type: 3, flags: 1 }]);
        s.push({ ignored: 99 });
        s.push({ ignored: 100 });
        s.push(null);
      },
      (e, s) => {
        e.emit('fields', [{ name: 'final_col', type: 3, flags: 1 }]);
        s.push({ final_col: 1 });
        s.push({ final_col: 2 });
        s.push(null);
      }
    ]);
    setupPool(adapter, mock.conn);
    vi.spyOn(adapter, 'killThread').mockResolvedValue(undefined);

    const seenFields: string[][] = [];
    const seenRows: Record<string, unknown>[] = [];
    const res = await adapter.query(
      'SELECT 99 AS ignored; SELECT final_col FROM t;',
      [],
      undefined,
      rows => seenRows.push(...rows),
      (fields: FieldInfo[]) => seenFields.push(fields.map(f => f.name)),
      undefined,
      undefined,
      { maxRows: 1 }
    );

    expect(seenFields).toEqual([['final_col']]);
    expect(seenRows).toEqual([{ final_col: 1 }]);
    expect(res.rows).toEqual([]);
    expect(res.rowCount).toBe(1);
    expect(res.truncated).toBe(true);
    expect(mock.destroy).toHaveBeenCalledTimes(1);
  });

  it('keeps a single statement unchanged, including a trailing semicolon', async () => {
    const adapter = new MySQLAdapter();
    const mock = createScriptConnection(503, [
      (e, s) => {
        e.emit('fields', [{ name: 'x', type: 3, flags: 1 }]);
        s.push({ x: 7 });
        s.push(null);
      }
    ]);
    setupPool(adapter, mock.conn);

    const res = await adapter.query('SELECT 7 AS x;');
    expect(mock.executedSql).toEqual(['SELECT 7 AS x;']);
    expect(res.rows).toEqual([{ x: 7 }]);
    expect(res.sql).toBe('SELECT 7 AS x;');
  });

  it('rejects positional parameters on multi-statement scripts before checking out a connection', async () => {
    const adapter = new MySQLAdapter();
    const mock = createScriptConnection(504, []);
    const getConnection = setupPool(adapter, mock.conn);

    await expect(adapter.query('INSERT INTO ct VALUES (?); SELECT ?;', [1, 2])).rejects.toThrow(
      /single statement/i
    );
    expect(getConnection).not.toHaveBeenCalled();
  });

  it('stops remaining statements when cancelled mid-script', async () => {
    const adapter = new MySQLAdapter();
    const executedSql: string[] = [];
    const firstStream = new Readable({ objectMode: true, read() {} });
    const firstEmitter = Object.assign(new EventEmitter(), { stream: vi.fn(() => firstStream) });

    const rawConn = {
      query: vi.fn((arg: string | { sql: string }) => {
        const sql = typeof arg === 'string' ? arg : arg.sql;
        executedSql.push(sql);
        return firstEmitter;
      })
    };
    const conn = {
      threadId: 505,
      connection: rawConn,
      release: vi.fn(),
      destroy: vi.fn(),
      query: vi.fn().mockResolvedValue([[], []])
    };
    setupPool(adapter, conn);
    const killSpy = vi.spyOn(adapter, 'killThread').mockResolvedValue(undefined);

    const pending = adapter.query(
      'SELECT SLEEP(10); SELECT 2;',
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { queryId: 'q-script-cancel' }
    );
    await Promise.resolve();

    expect(executedSql).toEqual(['SELECT SLEEP(10)']);
    expect(await adapter.cancelQuery('q-script-cancel')).toBe(true);
    expect(killSpy).toHaveBeenCalledWith(505);

    firstStream.push(null);
    await expect(pending).rejects.toMatchObject({ code: 'ECANCEL' });
    expect(executedSql).toEqual(['SELECT SLEEP(10)']);
    expect(conn.destroy).toHaveBeenCalledTimes(1);
    expect(conn.release).not.toHaveBeenCalled();
    expect(adapter.activeQueries.has('q-script-cancel')).toBe(false);
  });

  it('does not start the next statement if cancelled right as the prior statement completes', async () => {
    const adapter = new MySQLAdapter();
    const executedSql: string[] = [];
    const firstStream = new Readable({ objectMode: true, read() {} });
    const firstEmitter = Object.assign(new EventEmitter(), { stream: vi.fn(() => firstStream) });

    const rawConn = {
      query: vi.fn((arg: string | { sql: string }) => {
        const sql = typeof arg === 'string' ? arg : arg.sql;
        executedSql.push(sql);
        return firstEmitter;
      })
    };
    const conn = {
      threadId: 506,
      connection: rawConn,
      release: vi.fn(),
      destroy: vi.fn(),
      query: vi.fn().mockResolvedValue([[], []])
    };
    setupPool(adapter, conn);
    vi.spyOn(adapter, 'killThread').mockResolvedValue(undefined);

    const pending = adapter.query(
      'SELECT 1; SELECT 2;',
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { queryId: 'q-between-stmts' }
    );
    await Promise.resolve();

    // Cancel without waiting for killThread to reject statement 1
    const cancelPromise = adapter.cancelQuery('q-between-stmts');
    firstStream.push({ '1': 1 });
    firstStream.push(null);

    await expect(pending).rejects.toMatchObject({ code: 'ECANCEL' });
    await expect(cancelPromise).resolves.toBe(true);
    expect(executedSql).toEqual(['SELECT 1']);
    expect(conn.destroy).toHaveBeenCalledTimes(1);
  });
});
