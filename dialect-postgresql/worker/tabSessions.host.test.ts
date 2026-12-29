import { EventEmitter } from 'node:events';
import type { Pool, PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { TabSessions, type SessionTarget } from './tabSessions';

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

function setup() {
  const { pool, clients } = fakePool();
  const sessions = new TabSessions();
  const target = (schemaName = 'public', to: unknown = pool): SessionTarget => ({
    pool: to as Pool,
    database: 'app',
    schemaName,
    searchPathSql: `SET search_path TO ${schemaName}`
  });
  const start = (sql: string, schemaName?: string, tab = 'tab') =>
    sessions.lease(tab, target(schemaName), { sql, hasTimeout: false });
  const run = async (sql: string, schemaName?: string, tab?: string) => {
    const lease = await start(sql, schemaName, tab);
    await lease.client.query(sql).catch(() => undefined);
    return lease.finish();
  };
  return { sessions, pool, clients, target, start, run };
}

const settled = () => new Promise(resolve => setImmediate(resolve));

describe('TabSessions', () => {
  it('keeps the connection of a transaction until it ends', async () => {
    const { pool, clients, run } = setup();
    expect(await run('BEGIN')).toBe(true);
    expect(pool.options.max).toBe(11);
    expect(await run('SELECT 1')).toBe(true);
    expect(await run('COMMIT')).toBe(false);
    expect(clients).toHaveLength(1);
    expect(clients[0].release).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(clients[0].listenerCount('error') + clients[0].listenerCount('end')).toBe(0);
    expect(pool.options.max).toBe(10);
  });

  it('runs the statements of one tab one after the other, also before it keeps a connection', async () => {
    const { clients, start } = setup();
    const first = await start('BEGIN');
    const second = start('SELECT 1');
    await settled();
    expect(clients).toHaveLength(1);
    await first.client.query('BEGIN');
    await first.finish();
    expect(await second).toMatchObject({ isHeld: true, client: first.client });
  });

  it.each(['error', 'end'])('says once that the connection is gone after %s', async event => {
    const { clients, pool, run, sessions } = setup();
    await run('BEGIN');
    clients[0].emit(event, new Error('gone'));
    expect(sessions.endIdleIn(pool as unknown as Pool)).toBe(true);
    await run('BEGIN');
    clients[1].emit(event, new Error('gone'));
    await expect(run('SELECT 1')).rejects.toThrow(/open transaction was rolled back/);
    expect(await run('SELECT 1')).toBe(false);
    expect(pool.options.max).toBe(10);
  });

  it('notices a connection that is lost while its first statement runs', async () => {
    const { clients, start, run } = setup();
    const lease = await start('BEGIN; SELECT 1');
    await lease.client.query('BEGIN');
    clients[0].emit('error', new Error('gone'));
    expect(await lease.finish()).toBe(false);
    await expect(run('SELECT 1')).rejects.toThrow(/open transaction was rolled back/);
  });

  it('gives a connection back once when the tab closes while it commits', async () => {
    const { clients, pool, run, sessions } = setup();
    await run('BEGIN');
    const { promise, resolve } = Promise.withResolvers<void>();
    clients[0].next = () => promise;
    const committed = sessions.resolve('tab', true, false);
    await settled();
    sessions.close('tab');
    resolve();
    await committed;
    expect(clients[0].release).toHaveBeenCalledOnce();
    expect(pool.options.max).toBe(10);
  });

  it('sends nothing more on a connection that was closed while its statement ran', async () => {
    const { clients, run, sessions, start } = setup();
    await run('BEGIN');
    const lease = await start('SELECT 1');
    clients[0].readyForQuery = false;
    sessions.close('tab');
    expect(await lease.finish()).toBe(false);
    expect(clients[0].sent).toEqual(['BEGIN']);
    expect(clients[0].release).toHaveBeenCalledOnce();
  });

  it('drops a connection that breaks before the server is done with a failed statement', async () => {
    const { clients, start } = setup();
    const lease = await start('SELECT nope');
    clients[0].readyForQuery = false;
    clients[0].next = () => Promise.reject(new Error('Connection terminated'));
    expect(await lease.finish()).toBe(false);
    expect(clients[0].release).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('keeps nothing after a COMMIT that failed, and does not claim a second one worked', async () => {
    const { clients, pool, run, sessions } = setup();
    await run('BEGIN');
    clients[0].next = () => Promise.reject(new Error('violates foreign key constraint'));
    await expect(sessions.resolve('tab', true, false)).rejects.toThrow(/foreign key/);
    expect(pool.options.max).toBe(10);
    await expect(sessions.resolve('tab', true, false)).rejects.toThrow(/Nothing was committed/);
    await expect(sessions.resolve('tab', false, false)).resolves.toBeUndefined();
  });

  it('rolls back a lost transaction without an error, as it was asked to', async () => {
    const { clients, run, sessions } = setup();
    await run('BEGIN');
    clients[0].emit('error', new Error('gone'));
    await expect(sessions.resolve('tab', false, false)).resolves.toBeUndefined();
  });

  it('does not run statements of a tab that closed while they waited', async () => {
    const { clients, pool, sessions, start } = setup();
    const { promise, resolve } = Promise.withResolvers<void>();
    const client = new FakeClient();
    pool.connect.mockImplementationOnce(async () => {
      await promise;
      return client as unknown as PoolClient;
    });
    const connecting = start('BEGIN');
    const queued = start('BEGIN');
    await settled();
    sessions.closeAll();
    resolve();
    await expect(connecting).rejects.toThrow(/did not run/);
    await expect(queued).rejects.toThrow(/did not run/);
    expect(client.release).toHaveBeenCalledOnce();
    expect(clients).toHaveLength(0);
  });

  it('moves to another schema only when the transaction accepts it, and again after its end', async () => {
    const { clients, run } = setup();
    await run('BEGIN');
    clients[0].status = 'E';
    await run('ROLLBACK', 's2');
    expect(clients[0].sent).toEqual(['BEGIN', 'ROLLBACK']);

    await run('CREATE TEMP TABLE t (id int)');
    await run('BEGIN');
    await run('SELECT 1', 's2');
    await run('ROLLBACK', 's2');
    await run('SELECT 2', 's2');
    await run('SELECT 3', 's2');
    expect(clients[1].sent.slice(2)).toEqual([
      'SET search_path TO s2',
      'SELECT 1',
      'ROLLBACK',
      'SET search_path TO s2',
      'SELECT 2',
      'SELECT 3'
    ]);
  });

  it('keeps the connection of a script that failed after it changed a setting', async () => {
    const { clients, start, run } = setup();
    const lease = await start('SELECT pg_advisory_lock(1); SELECT nope');
    await lease.finish();
    expect(clients[0].release).not.toHaveBeenCalled();
    await run('SELECT 1', undefined, 'other');
    expect(clients).toHaveLength(2);
  });

  it('reads the state of the transaction only after the server is done with a failed statement', async () => {
    const { clients, start, sessions } = setup();
    const lease = await start('BEGIN; SELECT nope');
    clients[0].readyForQuery = false;
    expect(await lease.finish()).toBe(true);
    await expect(sessions.resolve('tab', true, false)).rejects.toThrow(/rolled back/);
  });

  it('wakes a statement that waits for a place when it makes one', async () => {
    const { pool, clients, start } = setup();
    const lease = await start('BEGIN');
    await lease.client.query('BEGIN');
    pool.waitingCount = 1;
    await lease.finish();
    await settled();
    expect(pool.connect).toHaveBeenCalledTimes(2);
    expect(clients[1].release).toHaveBeenCalledOnce();
  });
});
