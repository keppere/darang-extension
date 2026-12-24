import type { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import type { MongoAdapter } from './MongoAdapter';
import { mongoPipelineOps } from './ops.pipeline';
import { startLossyProxy } from './testing/lossyProxy';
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

const previewOutcome = (adapter: MongoAdapter, what: string, pipeline: string, signal = never) =>
  mongoPipelineOps['mongo.previewPipeline'].run(adapter, request(what, pipeline), { signal });

async function preview(...args: Parameters<typeof previewOutcome>) {
  const outcome = await previewOutcome(...args);
  if (outcome.kind !== 'done') throw new Error(outcome.message);
  return outcome.preview;
}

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
    await db.collection(nameOf('few')).insertMany([{ n: 1 }, { n: 2 }, { n: 3 }]);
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

  it('names no limit that left nothing out', async () => {
    const [few, grown] = await Promise.all([
      preview(adapter, 'few', '[{ $sort: { n: -1 } }]'),
      preview(adapter, 'few', '[{ $unionWith: "numbers" }, { $count: "n" }]')
    ]);
    expect(few.documentEjsons).toHaveLength(3);
    expect(few.limitedAt).toBeUndefined();
    expect(grown.limitedAt).toBe('$count');
  });

  it('gives the same documents to a sort and to the stage after it', async () => {
    const sort = '{ $sort: { tie: 1 } }';
    const sorted = await preview(adapter, 'numbers', `[${sort}]`);
    const next = await preview(adapter, 'numbers', `[${sort}, { $limit: 5 }]`);
    expect(next.documentEjsons).toEqual(sorted.documentEjsons.slice(0, 5));
  });

  it("answers with the server's error, so that its values are not thrown into a log", async () => {
    const outcome = await previewOutcome(
      adapter,
      'numbers',
      '[{ $project: { a: { $toInt: { $concat: ["ann@secret", { $toString: "$n" }] } } } }]'
    );
    expect(outcome).toMatchObject({
      kind: 'failed',
      message: expect.stringContaining('ann@secret')
    });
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

    expect(await runWith(adapter, out)).toEqual({ kind: 'done' });
    expect(await count('out')).toBe(5);
    await runWith(adapter, `[{ $match: { n: 7 } }, { $merge: { into: "${nameOf('out')}" } }]`);
    expect(await count('out')).toBe(6);
  });

  it('says that $merge keeps what it had changed when it fails', async () => {
    const into = nameOf('partly');
    await runWith(adapter, `[{ $match: { n: 3 } }, { $out: "${into}" }]`);
    const outcome = await runWith(
      adapter,
      `[{ $match: { n: { $lt: 5 } } }, { $sort: { n: 1 } }, { $merge: { into: "${into}", whenMatched: "fail" } }]`
    );
    expect(outcome).toMatchObject({
      kind: 'failed',
      message: expect.stringMatching(/duplicate key.*\$merge had already changed stay changed\.$/s)
    });
    expect(await count('partly')).toBeGreaterThanOrEqual(1);
  });

  it.each(['$out', '$merge'])('does not say that a %s failed when its answer is lost', async op => {
    const into = `lost_${op.slice(1)}`;
    const proxy = await startLossyProxy(port);
    const through = await connectToLab(proxy.port, { connectTimeoutSec: 1 });
    try {
      proxy.loseNext('aggregate', 'after', true);
      const pipeline = `[{ $match: { n: { $lt: 5 } } }, { ${op}: "${nameOf(into)}" }]`;
      const outcome = await runWith(through, pipeline);
      expect(outcome).toMatchObject({
        kind: 'unknown',
        message: expect.stringMatching(/did not confirm.*may/s)
      });
      expect(await count(into)).toBe(5);
    } finally {
      await through.disconnect();
      await proxy.close();
    }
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
    expect(await slow).toEqual({ kind: 'stopped', message: 'Stopped.' });
    expect(await has('stopped')).toBe(false);
  });

  it('says that a stopped $merge keeps what it had changed', async () => {
    const stop = new AbortController();
    const slow = runWith(adapter, `[${SLOW}, { $merge: "${nameOf('merged')}" }]`, {
      signal: stop.signal
    });
    setTimeout(() => stop.abort(), 200);
    expect(await slow).toEqual({
      kind: 'stopped',
      message: 'Stopped. Documents that $merge had already changed stay changed.'
    });
  });
});
