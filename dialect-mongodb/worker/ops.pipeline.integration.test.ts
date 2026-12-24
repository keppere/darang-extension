import type { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import type { MongoAdapter } from './MongoAdapter';
import { mongoPipelineOps } from './ops.pipeline';
import {
  connectToLab,
  insertNumbered,
  isLabUp,
  LAB_DATABASE,
  labClient,
  SLOW_FILTER,
  TOPOLOGIES
} from './testing/mongoLab';
import { parseTestValue } from './testing/values';

const PREFIX = `m7_${process.pid}`;
const nameOf = (what: string) => `${PREFIX}_${what}`;
const never = new AbortController().signal;
const request = (what: string, pipeline: string) => ({
  database: LAB_DATABASE,
  collection: nameOf(what),
  pipelineEjson: writeEjson(parseTestValue(pipeline))
});

const preview = (adapter: MongoAdapter, what: string, pipeline: string, signal = never) =>
  mongoPipelineOps['mongo.previewPipeline'].run(adapter, request(what, pipeline), { signal });

const runWith = (
  adapter: MongoAdapter,
  pipeline: string,
  { isConfirmed = true, signal = never } = {}
) =>
  mongoPipelineOps['mongo.runPipeline'].run(
    adapter,
    { ...request('numbers', pipeline), isConfirmed },
    { signal }
  );

const SLOW = `{ $match: ${JSON.stringify(SLOW_FILTER)} }`;

describe.skipIf(!isLabUp).each(TOPOLOGIES)('pipeline ops on a %s', (_topology, port) => {
  let app: MongoClient;
  let adapter: MongoAdapter;
  let readOnly: MongoAdapter;
  const collections = () => app.db(LAB_DATABASE).listCollections({}, { nameOnly: true }).toArray();
  const has = async (what: string) =>
    (await collections()).some(({ name }) => name === nameOf(what));
  const count = (what: string) => app.db(LAB_DATABASE).collection(nameOf(what)).countDocuments();

  beforeAll(async () => {
    [app, adapter, readOnly] = await Promise.all([
      labClient(port),
      connectToLab(port),
      connectToLab(port, { mongoOptions: { readOnly: true } })
    ]);
    const db = app.db(LAB_DATABASE);
    await insertNumbered(db.collection(nameOf('numbers')), 12_000);
    const body = 'x'.repeat(900 * 1024);
    await db.collection(nameOf('heavy')).insertMany([{ body }, { body }, { body }]);
  }, 60_000);

  afterAll(async () => {
    for (const { name } of await collections()) {
      if (name.startsWith(PREFIX)) await app.db(LAB_DATABASE).dropCollection(name);
    }
    await Promise.all([adapter?.disconnect(), readOnly?.disconnect(), app?.close()]);
  });

  it('gives the first documents, and says that there are more', async () => {
    const all = await preview(adapter, 'numbers', '[]');
    expect(all.documentEjsons).toHaveLength(20);
    expect(all).toMatchObject({ hasMore: true, isCutBySize: false });
    const few = await preview(adapter, 'numbers', '[{ $match: { n: { $lt: 3 } } }]');
    expect(few.documentEjsons).toHaveLength(3);
    expect(few.hasMore).toBe(false);
  });

  it('limits what a stage that reads everything gets, and names it', async () => {
    const counted = await preview(adapter, 'numbers', '[{ $count: "n" }]');
    expect(counted.limitedAt).toBe('$count');
    expect(counted.documentEjsons).toEqual(['{"n":{"$numberInt":"10000"}}']);
    const small = await preview(adapter, 'numbers', '[{ $limit: 50 }, { $count: "n" }]');
    expect(small.limitedAt).toBeUndefined();
    expect(small.documentEjsons).toEqual(['{"n":{"$numberInt":"50"}}']);
  });

  it('stops at its size', async () => {
    const heavy = await preview(adapter, 'heavy', '[]');
    expect(heavy).toMatchObject({ hasMore: true, isCutBySize: true });
    expect(heavy.documentEjsons).toHaveLength(2);
  });

  it('keeps the order of fields that are named by numbers', async () => {
    const { documentEjsons } = await preview(
      adapter,
      'numbers',
      '[{ $limit: 1 }, { $project: { _id: 0, b: { $literal: { "2": 1, "1": 1 } } } }]'
    );
    expect(documentEjsons[0]).toMatch(/"2".*"1"/);
  });

  it.each([
    ['$out', `[{ $out: "${nameOf('never')}" }]`],
    ['$merge', `[{ $merge: { into: "${nameOf('never')}" } }]`],
    ['$merge after other stages', `[{ $limit: 1 }, { $merge: "${nameOf('never')}" }]`],
    ['JavaScript', '[{ $match: { $where: "true" } }]'],
    ['an internal operator', '[{ $group: { _id: 1, x: { $_internalJsReduce: {} } } }]']
  ])('refuses %s in a preview, on any connection', async (_what, pipeline) => {
    for (const connection of [adapter, readOnly]) {
      await expect(preview(connection, 'numbers', pipeline)).rejects.toMatchObject({
        code: 'MONGO_REFUSED'
      });
    }
    expect(await has('never')).toBe(false);
  });

  it('can be stopped, and the connection works on', async () => {
    const stop = new AbortController();
    const slow = preview(adapter, 'numbers', `[${SLOW}, { $count: "n" }]`, stop.signal);
    setTimeout(() => stop.abort(), 200);
    await expect(slow).rejects.toMatchObject({ code: 'MONGO_STOPPED' });
    expect((await preview(adapter, 'numbers', '[]')).documentEjsons).toHaveLength(20);
  });

  it('writes only once it is confirmed, and never on a read-only connection', async () => {
    const out = `[{ $match: { n: { $lt: 5 } } }, { $out: "${nameOf('out')}" }]`;
    await expect(runWith(adapter, out, { isConfirmed: false })).rejects.toMatchObject({
      code: 'ECONFIRM'
    });
    await expect(runWith(readOnly, out)).rejects.toMatchObject({ code: 'MONGO_READ_ONLY' });
    expect(await has('out')).toBe(false);

    expect(await runWith(adapter, out)).toEqual({ done: true });
    expect(await count('out')).toBe(5);
    await runWith(adapter, `[{ $match: { n: 7 } }, { $merge: { into: "${nameOf('out')}" } }]`);
    expect(await count('out')).toBe(6);
  });

  it('runs no pipeline that only reads: its result would be lost', async () => {
    await expect(runWith(adapter, '[{ $limit: 1 }]')).rejects.toMatchObject({
      code: 'MONGO_UNSUPPORTED'
    });
  });

  it('stops a pipeline that writes, and $out leaves nothing', async () => {
    const stop = new AbortController();
    const slow = runWith(adapter, `[${SLOW}, { $out: "${nameOf('stopped')}" }]`, {
      signal: stop.signal
    });
    setTimeout(() => stop.abort(), 200);
    await expect(slow).rejects.toMatchObject({ code: 'MONGO_STOPPED' });
    expect(await has('stopped')).toBe(false);
  });
});
