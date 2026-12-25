import type { Document, MongoClient } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sleep } from '@shared/utils/async';
import type { MongoOperationsResult } from '@ext/dialect-mongodb/shared/insightsOps';
import type { ServerOperation } from '@ext/dialect-mongodb/shared/serverOperations';
import type { TopologyPart } from '@ext/dialect-mongodb/shared/topologyOps';
import type { MongoAdapter } from './MongoAdapter';
import { isReadOnly, ops } from './index';
import { mongoInsightsOps } from './ops.insights';
import {
  connectToLab,
  insertNumbered,
  isLabUp,
  LAB_DATABASE,
  labClient,
  labConfig,
  SHARDED,
  shardCollection,
  SLOW_FILTER,
  TOPOLOGIES
} from './testing/mongoLab';

/** No router: that one has no profiler. */
const SERVER = TOPOLOGIES[0][1];
const PREFIX = `m8b_${process.pid}`;
/** A database of this run alone: the profiler and its records belong to a database. */
const PROFILED = `${PREFIX}_profiled`;
const signal = new AbortController().signal;
/** All in one operation: each further batch is an operation with an id of its own. */
const batchSize = 5_000;

function read<T>(part: TopologyPart<T>): T {
  if (part.kind === 'refused') throw new Error(part.problem);
  return part.value;
}
const problemOf = (part: TopologyPart<unknown>) =>
  part.kind === 'refused' ? part.problem : undefined;

async function as<T>(port: number, user: string, work: (adapter: MongoAdapter) => Promise<T>) {
  const adapter = await connectToLab(port, { user });
  try {
    return await work(adapter);
  } finally {
    await adapter.disconnect();
  }
}

const run = {
  status: (adapter: MongoAdapter) =>
    mongoInsightsOps['mongo.serverStatus'].run(adapter, {}, { signal }),
  database: (adapter: MongoAdapter, database = LAB_DATABASE) =>
    mongoInsightsOps['mongo.databaseInsights'].run(adapter, { database }, { signal }),
  operations: (adapter: MongoAdapter): Promise<MongoOperationsResult> =>
    mongoInsightsOps['mongo.currentOp'].run(adapter, {}, { signal }),
  kill: (adapter: MongoAdapter, opId: string) =>
    mongoInsightsOps['mongo.killOp'].run(adapter, { opId }, { signal }),
  slow: (adapter: MongoAdapter, database = LAB_DATABASE) =>
    mongoInsightsOps['mongo.slowOperations'].run(
      adapter,
      { database, order: 'slowest' },
      { signal }
    ),
  profiling: (adapter: MongoAdapter, database: string, slowMs?: number) =>
    mongoInsightsOps['mongo.setProfiling'].run(adapter, { database, slowMs }, { signal }),
  log: (adapter: MongoAdapter, onlyProblems = false) =>
    mongoInsightsOps['mongo.serverLog'].run(adapter, { log: 'global', onlyProblems }, { signal })
};

async function withUser<T>(
  port: number,
  name: string,
  roles: Document[],
  work: (adapter: MongoAdapter) => Promise<T>
): Promise<T> {
  const root = await labClient(port, 'root');
  try {
    await root.db('admin').command({ createUser: name, pwd: '123456', roles });
    return await as(port, name, work);
  } finally {
    await root.db('admin').removeUser(name);
    await root.close();
  }
}

/** Waits for the operation with this comment to show up in the list. */
async function findOperation(adapter: MongoAdapter, marker: string): Promise<ServerOperation> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const { items } = read((await run.operations(adapter)).operations);
    const found = items.find(({ text }) => text.includes(marker));
    if (found) return found;
    await sleep(50);
  }
  throw new Error('The operation never showed up');
}

describe.skipIf(!isLabUp).each(TOPOLOGIES)('on a %s', (topology, port) => {
  const collection = `${PREFIX}_items`;
  let root: MongoClient;

  beforeAll(async () => {
    root = await labClient(port, 'root');
    if (port === SHARDED) await shardCollection(root, collection, { _id: 'hashed' });
    const items = root.db(LAB_DATABASE).collection(collection);
    await insertNumbered(items, 2_000);
    await items.createIndex({ n: 1 });
    // A cluster takes no unique index that leaves out the shard key.
    await items.createIndex({ unused: 1 }, { unique: port !== SHARDED, sparse: true });
    await items.find({ n: 5 }).toArray();
  }, 60_000);

  afterAll(async () => {
    if (!root) return;
    await root.db(LAB_DATABASE).dropCollection(collection);
    await root.db(LAB_DATABASE).dropCollection(`${PREFIX}_readings`);
    await root.close();
  });

  it('reads the state of the server, with counters that go up', async () => {
    await as(port, 'root', async adapter => {
      const first = read(await run.status(adapter));
      await root.db(LAB_DATABASE).collection(collection).findOne({ n: 1 });
      const second = read(await run.status(adapter));
      expect(first.isRouter).toBe(port === SHARDED);
      expect(first.connections.current).toBeGreaterThan(0);
      expect(first.residentBytes).toBeGreaterThan(0);
      expect(second.uptimeMs).toBeGreaterThan(first.uptimeMs);
      expect(second.operations.query).toBeGreaterThan(first.operations.query);
      expect([!!first.cache, !!first.queues]).toEqual([port !== SHARDED, port !== SHARDED]);
      if (port !== SHARDED) {
        expect(first.queues?.readTickets?.total).toBeGreaterThan(0);
        expect(first.cache?.maxBytes).toBeGreaterThan(0);
      }
    });
  });

  it('measures the collections and finds the index that nothing uses', async () => {
    await as(port, 'root', async adapter => {
      const { kind, totals, collections, indexes } = await run.database(adapter);
      expect(kind).toBe(
        { standalone: 'standalone', 'replica set': 'replicaSet', 'sharded cluster': 'sharded' }[
          topology
        ]
      );
      expect(read(totals).documents).toBeGreaterThanOrEqual(2_000);
      const size = read(collections).items.find(item => item.collection === collection);
      expect(size).toMatchObject({ documents: 2_000 });
      expect(size?.indexSizes['unused_1']).toBeGreaterThan(0);
      const uses = read(indexes).filter(index => index.collection === collection);
      const byName = (name: string) => uses.find(index => index.name === name);
      expect(byName('n_1')?.operations).toBeGreaterThan(0);
      expect(byName('unused_1')).toMatchObject({
        key: '{ unused: 1 }',
        operations: 0,
        isUnique: port !== SHARDED,
        sinceMs: expect.any(Number) as number
      });
      expect(byName('unused_1')?.hosts).toHaveLength(port === SHARDED ? 2 : 1);
    });
  });

  it('shows no number of documents for a time series instead of none', async () => {
    const readings = `${PREFIX}_readings`;
    const db = root.db(LAB_DATABASE);
    await db.createCollection(readings, { timeseries: { timeField: 'at' } });
    await db.collection(readings).insertMany([{ at: new Date(0) }, { at: new Date(1) }]);
    await as(port, 'root', async adapter => {
      const size = read((await run.database(adapter)).collections).items.find(
        item => item.collection === readings
      );
      expect(size?.dataBytes).toBeGreaterThan(0);
      expect(size).not.toHaveProperty('documents');
    });
  });

  it('names the role for each part that a user with readWrite cannot see', async () => {
    await as(port, 'app', async adapter => {
      expect(problemOf(await run.status(adapter))).toBe(
        'Your user has no access to serverStatus. It needs the role "clusterMonitor".'
      );
      const { totals, collections, indexes } = await run.database(adapter);
      expect(read(totals).collections).toBeGreaterThan(0);
      expect(read(collections).items.some(item => item.collection === collection)).toBe(true);
      expect(problemOf(indexes)).toContain('"clusterMonitor", or "dbAdmin"');
      const { operations, ownOnlyReason } = await run.operations(adapter);
      expect(operations.kind).toBe('read');
      expect(ownOnlyReason).toContain('the privilege "inprog"');
      expect(problemOf((await run.log(adapter)).lines)).toContain('"clusterMonitor"');
      const slow = await run.slow(adapter);
      if (port === SHARDED) expect(slow).toEqual({ kind: 'router' });
      else {
        if (slow.kind === 'router') throw new Error('Not a router');
        expect(problemOf(slow.status)).toContain('the role "dbAdmin"');
        expect(problemOf(slow.operations)).toContain('the role "dbAdmin"');
        await expect(run.profiling(adapter, LAB_DATABASE, 100)).rejects.toThrow(
          /no access to the setting of the profiler.*"dbAdmin"/
        );
      }
    });
  });

  it('is complete for a user with clusterMonitor and nothing else', async () => {
    const roles = [{ role: 'clusterMonitor', db: 'admin' }];
    await withUser(port, `${PREFIX}_monitor_${port}`, roles, async adapter => {
      read(await run.status(adapter));
      const { totals, indexes } = await run.database(adapter);
      read(totals);
      read(indexes);
      expect((await run.operations(adapter)).ownOnlyReason).toBeUndefined();
      expect(read((await run.log(adapter)).lines).items.length).toBeGreaterThan(0);
      const slow = await run.slow(adapter);
      if (slow.kind === 'read') expect(read(slow.status).slowMs).toBeGreaterThanOrEqual(0);
    });
  });

  it("lists somebody's operation with who, what and how long, and stops it", async () => {
    const marker = `${PREFIX}_stop_${port}`;
    const app = await labClient(port);
    const running = app
      .db(LAB_DATABASE)
      .collection(collection)
      .find({ ...SLOW_FILTER, note: { $ne: 'a value' } }, { comment: marker, batchSize })
      .toArray()
      .catch((err: unknown) => err as { codeName?: string });
    try {
      await as(port, 'root', async adapter => {
        const operation = await findOperation(adapter, marker);
        expect(operation).toMatchObject({
          owner: 'user',
          user: 'app',
          name: 'find',
          isWrite: false
        });
        expect(operation.stopRefusal).toBeUndefined();
        expect(operation.namespace).toBe(`${LAB_DATABASE}.${collection}`);
        expect(operation.text).toContain('note: { $ne: "a value" }');
        expect(operation.text).not.toMatch(/lsid|\$db/);
        expect(operation.durationMs).toBeGreaterThanOrEqual(0);
        if (port === SHARDED) expect(operation.opId).toMatch(/^s[12]:/);
        // A cluster runs it once on each shard.
        for (let left = 5; left > 0; left--) {
          const { items } = read((await run.operations(adapter)).operations);
          const mine = items.filter(({ text }) => text.includes(marker));
          if (mine.length === 0) break;
          for (const { opId } of mine) await run.kill(adapter, opId);
          await sleep(200);
        }
        expect(await running).toMatchObject({ codeName: 'Interrupted' });
        expect(await run.kill(adapter, operation.opId)).toEqual({ outcome: 'ended' });
      });
    } finally {
      await app.close();
    }
  }, 30_000);

  it('lets a user stop an operation of their own', async () => {
    const marker = `${PREFIX}_own_${port}`;
    const app = await labClient(port);
    const running = app
      .db(LAB_DATABASE)
      .collection(collection)
      .find(SLOW_FILTER, { comment: marker, batchSize })
      .toArray()
      .catch((err: unknown) => err as { codeName?: string });
    try {
      await as(port, 'app', async adapter => {
        const { opId } = await findOperation(adapter, marker);
        if (port === SHARDED) expect(opId).toMatch(/^-?\d+$/);
        expect(await run.kill(adapter, opId)).toEqual({ outcome: 'sent' });
      });
      expect(await running).toMatchObject({ codeName: 'Interrupted' });
    } finally {
      await app.close();
    }
  }, 30_000);

  it("refuses to stop the server's own operations and Darang's", async () => {
    await as(port, 'root', async adapter => {
      const { items } = read((await run.operations(adapter)).operations);
      const servers = items.find(
        ({ owner, name }) => owner === 'server' && name === 'Checkpointer'
      );
      expect(servers?.stopRefusal).toContain('for its own work');
      await expect(run.kill(adapter, servers?.opId ?? '')).rejects.toMatchObject({
        code: 'MONGO_REFUSED'
      });

      const stop = new AbortController();
      const marker = `${PREFIX}_darang_${port}`;
      const query = adapter
        .runStoppable(
          (client, active) =>
            client
              .db(LAB_DATABASE)
              .collection(collection)
              .find({ ...SLOW_FILTER, note: { $ne: marker } }, { ...active.options(), batchSize })
              .toArray(),
          { signal: stop.signal }
        )
        .catch(() => 'stopped');
      const own = await findOperation(adapter, marker);
      expect(own).toMatchObject({ owner: 'darang' });
      await expect(run.kill(adapter, own.opId)).rejects.toThrow('Darang started it');
      stop.abort();
      expect(await query).toBe('stopped');
    });
  }, 30_000);

  it('needs the privilege "killop" for the operations of others', async () => {
    const marker = `${PREFIX}_other_${port}`;
    const app = await labClient(port);
    const running = app
      .db(LAB_DATABASE)
      .collection(collection)
      .find(SLOW_FILTER, { comment: marker, batchSize })
      .toArray()
      .catch(() => undefined);
    try {
      const roles = [{ role: 'clusterMonitor', db: 'admin' }];
      await withUser(port, `${PREFIX}_watcher_${port}`, roles, async adapter => {
        const { opId } = await findOperation(adapter, marker);
        await expect(run.kill(adapter, opId)).rejects.toThrow(/"hostManager".*"killop"/);
      });
    } finally {
      await app.close(true);
      await running;
    }
  }, 60_000);

  it('reads the log, the newest line first', async () => {
    await as(port, 'root', async adapter => {
      const { items, total } = read((await run.log(adapter)).lines);
      expect(total).toBeGreaterThanOrEqual(items.length);
      expect(items[0].atMs).toBeGreaterThanOrEqual(items[items.length - 1].atMs ?? Infinity);
      const problems = read((await run.log(adapter, true)).lines).items;
      expect(problems.every(({ severity }) => /fatal|error|warning/.test(severity))).toBe(true);
    });
  });

  it(`says that a ${topology} is a router, or has a profiler`, async () => {
    await as(port, 'root', async adapter => {
      const slow = await run.slow(adapter, PROFILED);
      expect(slow.kind).toBe(port === SHARDED ? 'router' : 'read');
      if (port === SHARDED) {
        await expect(run.profiling(adapter, PROFILED, 100)).rejects.toThrow(
          'A router has no profiler'
        );
      }
    });
  });
});

describe.skipIf(!isLabUp)('the totals of a database', () => {
  it('count what the list and the tree show', async () => {
    const name = `${PREFIX}_counted`;
    const root = await labClient(SERVER, 'root');
    try {
      const db = root.db(name);
      await db.collection('plain').insertOne({});
      await db.createCollection('series', { timeseries: { timeField: 'at' } });
      await db.createCollection('seen', { viewOn: 'plain', pipeline: [] });
      await as(SERVER, 'root', async adapter => {
        const { totals, collections } = await run.database(adapter, name);
        expect(read(totals)).toMatchObject({ collections: 2, views: 1 });
        expect(read(collections).total).toBe(2);
      });
    } finally {
      await root.db(name).dropDatabase();
      await root.close();
    }
  });
});

describe.skipIf(!isLabUp)('the profiler', () => {
  let root: MongoClient;
  beforeAll(async () => {
    root = await labClient(SERVER, 'root');
  });
  afterAll(async () => {
    await root.db(PROFILED).command({ profile: 0, slowms: 100 });
    await root.db(PROFILED).dropDatabase();
    await root.close();
  });

  it('is off until the user turns it on, and then shows slow operations', async () => {
    await insertNumbered(root.db(PROFILED).collection('items'), 200);
    await as(SERVER, 'root', async adapter => {
      const state = async () => {
        const slow = await run.slow(adapter, PROFILED);
        if (slow.kind === 'router') throw new Error('Not a router');
        return { status: read(slow.status), list: read(slow.operations), slow };
      };
      // Reading does not turn it on.
      expect((await state()).status.level).toBe(0);
      expect((await state()).list).toEqual({ items: [], total: 0 });

      await run.profiling(adapter, PROFILED, 20);
      expect((await state()).status).toEqual({
        level: 1,
        slowMs: 20,
        sampleRate: 1,
        hasFilter: false
      });
      await root
        .db(PROFILED)
        .collection('items')
        .find({ ...SLOW_FILTER, email: { $ne: 'somebody' } }, { batchSize })
        .toArray();
      const { items } = (await state()).list;
      expect(items[0]).toMatchObject({
        name: 'find',
        namespace: `${PROFILED}.items`,
        documentsExamined: 200,
        isCollectionScan: true,
        user: 'root@admin'
      });
      expect(items[0].durationMs).toBeGreaterThanOrEqual(20);
      expect(items[0].text).toContain('email: { $ne: "somebody" }');

      await run.profiling(adapter, PROFILED);
      expect((await state()).status.level).toBe(0);
      expect((await state()).status.slowMs).toBe(100);
      // What it recorded stays.
      expect((await state()).list.items.length).toBeGreaterThan(0);
    });
    await root.db(PROFILED).command({ profile: 0, slowms: 100 });
  }, 30_000);
});

describe.skipIf(!isLabUp)('the threshold, which all databases share', () => {
  const [ONE, OTHER] = [`${PREFIX}_one`, `${PREFIX}_other`];
  let root: MongoClient;
  const threshold = async () => (await root.db(OTHER).command({ profile: -1 })).slowms;
  const setTo = (slowms: number) => root.db(ONE).command({ profile: 0, slowms });
  beforeAll(async () => {
    root = await labClient(SERVER, 'root');
  });
  beforeEach(() => setTo(70));
  afterAll(async () => {
    await setTo(100);
    await root.close();
  });

  it('is put back when the profiler is turned off', async () => {
    await as(SERVER, 'root', async adapter => {
      await run.profiling(adapter, ONE, 5);
      await run.profiling(adapter, ONE, 6);
      expect(await threshold()).toBe(6);
      expect(await run.profiling(adapter, ONE)).toEqual({ slowMs: 70, isPutBack: true });
      expect(await threshold()).toBe(70);
    });
  });

  it('stays when someone else has set it since, or another database still uses it', async () => {
    await as(SERVER, 'root', async adapter => {
      await run.profiling(adapter, ONE, 5);
      await setTo(30);
      expect(await run.profiling(adapter, ONE)).toEqual({ slowMs: 30, isPutBack: false });

      await run.profiling(adapter, ONE, 5);
      await run.profiling(adapter, OTHER, 5);
      expect(await run.profiling(adapter, ONE)).toEqual({ slowMs: 5, isPutBack: false });
      expect(await run.profiling(adapter, OTHER)).toEqual({ slowMs: 30, isPutBack: true });
    });
  });
});

describe.skipIf(!isLabUp)('a read-only connection', () => {
  const overrides = { mongoOptions: { readOnly: true } };

  it('is told why nothing can be stopped or changed, and the host refuses both', async () => {
    const adapter = await connectToLab(SERVER, { user: 'root', ...overrides });
    try {
      expect((await run.operations(adapter)).stopRefusal).toBe('This connection is read-only.');
      expect(await run.slow(adapter)).toMatchObject({
        changeRefusal: 'This connection is read-only.'
      });
    } finally {
      await adapter.disconnect();
    }
    // The worker host refuses an op with `writes` where the pack says that the connection only reads.
    expect(isReadOnly?.(labConfig(SERVER, overrides))).toBe(true);
    const writing = Object.entries(ops ?? {}).filter(([, op]) => op?.writes);
    expect(writing.map(([name]) => name)).toEqual(
      expect.arrayContaining(['mongo.killOp', 'mongo.setProfiling'])
    );
  });
});
