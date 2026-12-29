import { EventEmitter } from 'node:events';
import type { Pool, PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { TabSessions } from '@host/worker/tabSessions';
import { postgresSessionDriver } from './tabSessions';

/** A client that follows BEGIN, COMMIT and ROLLBACK as the server does; `status` is what the server reported last. */
class FakeClient extends EventEmitter {
  status: 'I' | 'T' | 'E' = 'I';
  readyForQuery = true;
  sent: string[] = [];
  release = vi.fn();
  /** Set to make the next query wait or fail. */
  next?: () => Promise<void>;

  getTransactionStatus() {
    return this.status;
  }

  async query(sql: string) {
    this.sent.push(sql);
    if (sql === 'COMMIT' || sql === 'ROLLBACK') this.status = 'I';
    if (sql === 'BEGIN') this.status = 'T';
    const { next } = this;
    this.next = undefined;
    await next?.();
    if (sql !== '') return;
    this.status = 'E';
    this.readyForQuery = true;
  }
}

function fakePool() {
  const clients: FakeClient[] = [];
  const pool = {
    options: { max: 10 },
    waitingCount: 0,
    connect: vi.fn(async () => {
      const client = new FakeClient();
      clients.push(client);
      return client as unknown as PoolClient;
    })
  };
  return { pool, clients };
}

function setup(hasTimeout = false) {
  const { pool, clients } = fakePool();
  const sessions = new TabSessions(postgresSessionDriver(() => hasTimeout));
  const start = () => sessions.lease('tab', { pool: pool as unknown as Pool });
  const run = async (sql: string) => {
    const lease = await start();
    await lease.client.query(sql).catch(() => undefined);
    return lease.finish('nothing');
  };
  return { sessions, pool, clients, start, run };
}

const settled = () => new Promise(resolve => setImmediate(resolve));

describe('postgresSessionDriver', () => {
  it('gives a client back without listeners, with the pool as large as before', async () => {
    const { pool, clients, run } = setup();
    expect(await run('BEGIN')).toBe(true);
    expect(pool.options.max).toBe(11);
    expect(await run('COMMIT')).toBe(false);
    expect(clients[0].release).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(clients[0].listenerCount('error') + clients[0].listenerCount('end')).toBe(0);
    expect(pool.options.max).toBe(10);
  });

  it.each(['error', 'end'])('notices a lost connection by its %s', async event => {
    const { clients, run } = setup();
    await run('BEGIN');
    clients[0].emit(event, new Error('gone'));
    await expect(run('SELECT 1')).rejects.toThrow(/open transaction was rolled back/);
    expect(clients[0].release).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('takes the timeout of a statement off before the pool gets the client', async () => {
    const { clients, run } = setup(true);
    await run('SELECT 1');
    expect(clients[0].sent).toEqual(['SELECT 1', 'RESET statement_timeout']);
  });

  it('sends nothing more on a connection that was closed while its statement ran', async () => {
    const { clients, run, sessions, start } = setup();
    await run('BEGIN');
    const lease = await start();
    clients[0].readyForQuery = false;
    sessions.close('tab');
    expect(await lease.finish('nothing')).toBe(false);
    expect(clients[0].sent).toEqual(['BEGIN']);
    expect(clients[0].release).toHaveBeenCalledOnce();
  });

  it('drops a connection that breaks before the server is done with a failed statement', async () => {
    const { clients, start } = setup();
    const lease = await start();
    clients[0].readyForQuery = false;
    clients[0].next = () => Promise.reject(new Error('Connection terminated'));
    expect(await lease.finish('nothing')).toBe(false);
    expect(clients[0].release).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('reads the state of the transaction only after the server is done with a failed statement', async () => {
    const { clients, start, sessions } = setup();
    const lease = await start();
    clients[0].readyForQuery = false;
    expect(await lease.finish('nothing')).toBe(true);
    await expect(sessions.resolve('tab', true)).rejects.toThrow(/rolled back/);
  });

  it('wakes a statement that waits for a place when it makes one', async () => {
    const { pool, clients, start } = setup();
    const lease = await start();
    await lease.client.query('BEGIN');
    pool.waitingCount = 1;
    await lease.finish('nothing');
    await settled();
    expect(pool.connect).toHaveBeenCalledTimes(2);
    expect(clients[1].release).toHaveBeenCalledOnce();
  });
});
