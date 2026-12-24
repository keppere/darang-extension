import { MongoClient, type Collection } from 'mongodb';
import { sleep } from '@shared/utils/async';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MongoAdapter } from './MongoAdapter';
import { MongoServerKiller } from './mongoRunKiller';
import { MongoRuns, type MongoRunCallOptions } from './mongoRuns';
import {
  connectToLab,
  insertNumbered,
  isFullLab,
  isLabUp,
  LAB_DATABASE,
  LAB_LOGIN,
  labClient,
  shardCollection,
  SLOW_FILTER,
  TOPOLOGIES
} from './testing/mongoLab';

const NAME = `m2b_stop_${process.pid}`;
const DOCUMENTS = 3_000;

type SlowCall = (collection: Collection, options: MongoRunCallOptions) => Promise<unknown>;

const CALLS: Record<string, SlowCall> = {
  find: (c, options) => c.find(SLOW_FILTER, options).toArray(),
  aggregate: (c, options) =>
    c
      .aggregate([{ $match: SLOW_FILTER }, { $group: { _id: null, n: { $sum: 1 } } }], options)
      .toArray(),
  countDocuments: (c, options) => c.countDocuments(SLOW_FILTER, options),
  updateMany: (c, options) => c.updateMany(SLOW_FILTER, { $set: { touched: true } }, options),
  deleteMany: (c, options) => c.deleteMany({ ...SLOW_FILTER, n: { $gte: 100 } }, options),
  $out: (c, options) =>
    c.aggregate([{ $match: SLOW_FILTER }, { $out: `${NAME}_out` }], options).toArray()
};

/** How many operations with this comment run on the server, whoever started them. */
async function running(root: MongoClient, comment: string): Promise<number> {
  const operations = await root
    .db('admin')
    .aggregate([
      { $currentOp: { allUsers: true } },
      {
        $match: {
          $or: [{ 'command.comment': comment }, { 'cursor.originatingCommand.comment': comment }]
        }
      }
    ])
    .toArray();
  return operations.length;
}

async function until(condition: () => Promise<boolean>, what: string): Promise<void> {
  for (let waited = 0; waited < 5_000; waited += 25) {
    if (await condition()) return;
    await sleep(25);
  }
  throw new Error(`Timed out: ${what}`);
}

describe.skipIf(!isLabUp).each(TOPOLOGIES)('Stop on a %s', (name, port) => {
  let adapter: MongoAdapter;
  let root: MongoClient;

  const collectionOf = (client: MongoClient) => client.db(LAB_DATABASE).collection(NAME);

  beforeAll(async () => {
    root = await labClient(port, 'root');
    if (name === 'sharded cluster') await shardCollection(root, NAME, { _id: 'hashed' });
    await insertNumbered(collectionOf(root), DOCUMENTS);
    adapter = await connectToLab(port);
  }, 30_000);

  afterAll(async () => {
    await adapter?.disconnect();
    await root?.db(LAB_DATABASE).dropCollection(NAME);
    await root
      ?.db(LAB_DATABASE)
      .dropCollection(`${NAME}_out`)
      .catch(() => {});
    await root?.close();
  });

  it.each(Object.entries(CALLS))(
    'ends %s on the server',
    async (_call, call) => {
      const abort = new AbortController();
      let comment = '';
      const result = adapter.runStoppable(
        (client, run) => {
          const options = run.options();
          comment = options.comment;
          return call(collectionOf(client), options);
        },
        { signal: abort.signal }
      );
      const outcome = expect(result).rejects.toMatchObject({ code: 'MONGO_STOPPED' });
      await until(async () => (await running(root, comment)) > 0, 'the operation runs');
      const stoppedAt = Date.now();
      abort.abort();
      await outcome;
      expect(Date.now() - stoppedAt).toBeLessThan(3_000);
      await until(async () => (await running(root, comment)) === 0, 'the operation is gone');
    },
    20_000
  );

  it('ends an operation whose Stop overtakes it', async () => {
    const abort = new AbortController();
    const result = adapter.runStoppable(
      (client, run) => {
        const call = CALLS.updateMany(collectionOf(client), run.options());
        abort.abort();
        return call;
      },
      { signal: abort.signal }
    );
    await expect(result).rejects.toMatchObject({ code: 'MONGO_STOPPED' });
  }, 20_000);

  it('never ends the write after it, when it races the end of its run', async () => {
    for (let round = 0; round < 40; round++) {
      const abort = new AbortController();
      const run = adapter
        .runStoppable((client, r) => collectionOf(client).findOne({ n: round }, r.options()), {
          signal: abort.signal
        })
        .catch((err: { code?: string }) => expect(err.code).toBe('MONGO_STOPPED'));
      setTimeout(() => abort.abort(), round % 5);
      await run;
      const write = adapter.runStoppable((client, r) =>
        collectionOf(client).updateMany({ n: { $lt: 100 } }, { $set: { round } }, r.options())
      );
      await expect(write).resolves.toMatchObject({ matchedCount: 100 });
    }
  }, 30_000);

  it('finds the operation by its comment when the server refuses to kill sessions', async () => {
    const settings = {
      uri: `mongodb://localhost:${port}/?directConnection=true`,
      options: LAB_LOGIN
    };
    const killer = new MongoServerKiller(
      () => [`localhost:${port}`],
      () => settings,
      ({ uri, options }) => new MongoClient(uri, options)
    );
    const client = new MongoClient(settings.uri, settings.options);
    const runs = new MongoRuns(client, {
      killSession: async () => 'refused',
      killByComment: comment => killer.killByComment(comment),
      close: () => killer.close()
    });
    try {
      const abort = new AbortController();
      const result = runs.run(run => CALLS.aggregate(collectionOf(client), run.options()), {
        signal: abort.signal
      });
      setTimeout(() => abort.abort(), 300);
      await expect(result).rejects.toMatchObject({ code: 'MONGO_STOPPED' });
    } finally {
      await runs.close();
      await client.close();
    }
  }, 20_000);

  it('stops what is running when the connection closes', async () => {
    const other = await connectToLab(port);
    let comment = '';
    const result = other.runStoppable((client, run) => {
      const options = run.options();
      comment = options.comment;
      return CALLS.updateMany(collectionOf(client), options);
    });
    const outcome = expect(result).rejects.toBeInstanceOf(Error);
    await until(async () => (await running(root, comment)) > 0, 'the operation runs');
    await other.disconnect();
    await outcome;
    await until(async () => (await running(root, comment)) === 0, 'the operation is gone');
  }, 20_000);
});

describe.runIf(isFullLab)('Stop on a replica set that reads from its secondary', () => {
  it('reaches the member the operation runs on', async () => {
    const primary = await labClient(27118, 'root');
    const secondary = await labClient(27119, 'root');
    const name = `${NAME}_secondary`;
    await primary
      .db(LAB_DATABASE)
      .collection(name)
      .insertMany(
        Array.from({ length: DOCUMENTS }, (_, n) => ({ n })),
        { writeConcern: { w: 2 } }
      );
    const adapter = await connectToLab(27118, {
      mongoOptions: { uriOptions: 'replicaSet=rs0&readPreference=secondary' }
    });
    try {
      const abort = new AbortController();
      let comment = '';
      const result = adapter.runStoppable(
        (client, run) => {
          const options = run.options();
          comment = options.comment;
          return CALLS.countDocuments(client.db(LAB_DATABASE).collection(name), options);
        },
        { signal: abort.signal }
      );
      const outcome = expect(result).rejects.toMatchObject({ code: 'MONGO_STOPPED' });
      await until(async () => (await running(secondary, comment)) > 0, 'it runs on the secondary');
      abort.abort();
      await outcome;
      await until(async () => (await running(secondary, comment)) === 0, 'it is gone');
    } finally {
      await adapter.disconnect();
      await primary.db(LAB_DATABASE).dropCollection(name);
      await Promise.all([primary.close(), secondary.close()]);
    }
  }, 30_000);
});
