import { MongoNetworkError, MongoServerError, type Document, type MongoClient } from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
import type { MongoAdapter } from './MongoAdapter';
import type { MongoRun } from './mongoRuns';
import { mongoInsightsOps } from './ops.insights';

// What the lab cannot show: a connection to several routers, a lost connection, and a list that is old by the time
// somebody stops an operation. And that no error on its way to the window, which is logged there, quotes a command.

const SECRET = 'hunter2';
/** As the server words it: with the whole command. */
const refusal = (codeName: string, code: number) =>
  new MongoServerError({
    message: `not allowed on db-host:27017 to execute { find: "users", filter: { pwd: "${SECRET}" } }`,
    codeName,
    code
  });

interface FakeServer {
  readonly routers?: number;
  readonly running?: Document[] | Error;
  readonly command?: Document | Error;
}

function fakeAdapter({ routers = 0, running = [], command = { ok: 1 } }: FakeServer) {
  const answer = async <T>(value: T | Error): Promise<T> => {
    if (value instanceof Error) throw value;
    return value;
  };
  const send = vi.fn((_command: Document) => answer(command));
  const cursor = { toArray: () => answer(running) };
  const client = {
    options: { hosts: Array.from({ length: Math.max(1, routers) }) },
    db: () => ({ command: send, aggregate: () => cursor })
  } as unknown as MongoClient;
  const run = { options: () => ({ comment: 'darang:this' }) } as unknown as MongoRun;
  const adapter = {
    server: { isSharded: routers > 0 },
    isReadOnly: false,
    runStoppable: (work: (client: MongoClient, run: MongoRun) => Promise<unknown>) =>
      work(client, run)
  } as unknown as MongoAdapter;
  return { adapter, send };
}

const RUNNING = {
  opid: 12,
  op: 'query',
  desc: 'conn1',
  ns: 'shop.users',
  command: { find: 'users' }
};
const context = () => ({ signal: new AbortController().signal });
const stop = (adapter: MongoAdapter, opId = '12') =>
  mongoInsightsOps['mongo.killOp'].run(adapter, { opId }, context());

describe('stopping an operation', () => {
  it('asks for the number of an operation, or for the text of one on a shard', async () => {
    const { adapter, send } = fakeAdapter({ routers: 1, running: [RUNNING] });
    expect(await stop(adapter)).toEqual({ outcome: 'sent' });
    expect(send.mock.calls[0][0]).toMatchObject({ killOp: 1, op: 12 });
    await stop(adapter, 's1:12');
    expect(send.mock.calls[1][0]).toMatchObject({ killOp: 1, op: 's1:12' });
  });

  it('does nothing when it has ended', async () => {
    const { adapter, send } = fakeAdapter({ running: [] });
    expect(await stop(adapter)).toEqual({ outcome: 'ended' });
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ["the server's own", { ...RUNNING, desc: 'TTLMonitor' }, 0],
    ["Darang's", { ...RUNNING, command: { find: 'users', comment: 'darang:other' } }, 0],
    ['on one of several routers', RUNNING, 2]
  ])('is refused by the worker too when it is %s', async (_what, operation, routers) => {
    const { adapter, send } = fakeAdapter({ routers, running: [operation] });
    await expect(stop(adapter)).rejects.toMatchObject({ code: 'MONGO_REFUSED' });
    expect(send).not.toHaveBeenCalled();
  });
});

describe('an error, which is logged on its way to the window', () => {
  const ops = {
    'mongo.killOp': stop,
    'mongo.setProfiling': (adapter: MongoAdapter) =>
      mongoInsightsOps['mongo.setProfiling'].run(adapter, { database: 'shop' }, context())
  };

  it.each(Object.entries(ops))('of %s names the role and quotes no command', async (_op, run) => {
    const command = refusal('Unauthorized', 13);
    const { adapter } = fakeAdapter({ running: [RUNNING], command });
    const err = await run(adapter).then(
      () => undefined,
      (reason: Error) => reason
    );
    expect(err?.message).toMatch(/role/);
    expect(JSON.stringify([err?.message, err?.stack])).not.toMatch(/hunter2|db-host/);
  });

  it('of a lost connection names no host', async () => {
    const running = new MongoNetworkError(`connection 1 to db-host:27017 closed ${SECRET}`);
    const read = mongoInsightsOps['mongo.currentOp'].run(
      fakeAdapter({ running }).adapter,
      {},
      context()
    );
    const err = await read.then(
      () => undefined,
      (reason: Error) => reason
    );
    expect(err?.message).toMatch(/did not answer/);
    expect(JSON.stringify([err?.message, err?.stack])).not.toMatch(/hunter2|db-host/);
  });

  it('is not one at all for a part that is refused, which says why without the command', async () => {
    const { adapter } = fakeAdapter({ command: refusal('Unauthorized', 13) });
    const status = await mongoInsightsOps['mongo.serverStatus'].run(adapter, {}, context());
    expect(status).toEqual({ kind: 'refused', problem: expect.stringContaining('clusterMonitor') });
    expect(JSON.stringify(status)).not.toMatch(/hunter2|db-host/);
  });
});

describe('a router', () => {
  it('is asked for no profiler, which it does not have', async () => {
    const { adapter, send } = fakeAdapter({ routers: 1 });
    const request = { database: 'shop', order: 'latest' } as const;
    const slow = await mongoInsightsOps['mongo.slowOperations'].run(adapter, request, context());
    expect(slow).toEqual({ kind: 'router' });
    const set = mongoInsightsOps['mongo.setProfiling'].run(
      adapter,
      { database: 'shop', slowMs: 1 },
      context()
    );
    await expect(set).rejects.toMatchObject({ code: 'MONGO_REFUSED' });
    expect(send).not.toHaveBeenCalled();
  });
});
