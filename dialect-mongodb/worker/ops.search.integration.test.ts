import type { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import type { MongoSearchIndex, SearchIndexKind } from '@ext/dialect-mongodb/shared/searchIndexOps';
import type { MongoAdapter } from './MongoAdapter';
import { mongoPipelineOps } from './ops.pipeline';
import { mongoSearchOps } from './ops.search';
import { startLossyProxy } from './testing/lossyProxy';
import {
  connectToLab,
  isLabUp,
  isSearchLabUp,
  LAB_DATABASE,
  labClient,
  SEARCH_PORT,
  TOPOLOGIES
} from './testing/mongoLab';
import { parseTestValue } from './testing/values';

const hasSearch = await isSearchLabUp();
const PREFIX = `m14_${process.pid}`;
const { signal } = new AbortController();
const targetOf = (what: string) => ({
  database: LAB_DATABASE,
  collection: `${PREFIX}_${what}`
});
const ejsonOf = (text: string) => writeEjson(parseTestValue(text));

const list = (adapter: MongoAdapter, what: string) =>
  mongoSearchOps['mongo.listSearchIndexes'].run(adapter, targetOf(what), { signal });

async function indexesOf(
  adapter: MongoAdapter,
  what: string
): Promise<readonly MongoSearchIndex[]> {
  const listed = await list(adapter, what);
  if (listed.kind !== 'listed') throw new Error('The server has no Search');
  return listed.indexes;
}

const create = (
  adapter: MongoAdapter,
  what: string,
  index: string,
  definition: string,
  kind: SearchIndexKind = 'search'
) =>
  mongoSearchOps['mongo.createSearchIndex'].run(
    adapter,
    { ...targetOf(what), index, kind, definitionEjson: ejsonOf(definition) },
    { signal }
  );

const change = (
  adapter: MongoAdapter,
  what: string,
  index: string,
  definition: string,
  previousEjson: string
) =>
  mongoSearchOps['mongo.updateSearchIndex'].run(
    adapter,
    { ...targetOf(what), index, definitionEjson: ejsonOf(definition), previousEjson },
    { signal }
  );

const drop = (adapter: MongoAdapter, what: string, index: string) =>
  mongoSearchOps['mongo.dropSearchIndex'].run(adapter, { ...targetOf(what), index }, { signal });

async function preview(adapter: MongoAdapter, what: string, pipeline: string) {
  const request = { ...targetOf(what), pipelineEjson: ejsonOf(pipeline) };
  const outcome = await mongoPipelineOps['mongo.previewPipeline'].run(adapter, request, { signal });
  if (outcome.kind !== 'done') throw new Error(outcome.message);
  return outcome.preview;
}

const EVERY_FIELD = '{ mappings: { dynamic: true } }';
const VECTORS =
  '{ fields: [{ type: "vector", path: "v", numDimensions: 2, similarity: "cosine" }] }';

describe.skipIf(!isLabUp).each(TOPOLOGIES)('a %s without Search', (_topology, port) => {
  it('says so, and a change fails', async () => {
    const adapter = await connectToLab(port);
    try {
      expect(await list(adapter, 'none')).toEqual({ kind: 'absent' });
      expect(await create(adapter, 'none', 'default', EVERY_FIELD)).toMatchObject({
        kind: 'failed'
      });
    } finally {
      await adapter.disconnect();
    }
  });
});

describe.skipIf(!hasSearch)('search indexes', () => {
  let app: MongoClient;
  let adapter: MongoAdapter;
  const direct = { mongoOptions: { uriOptions: 'directConnection=true' } };

  const untilReady = (what: string) =>
    vi.waitFor(
      async () => {
        const waiting = (await indexesOf(adapter, what)).filter(({ status }) => status !== 'READY');
        expect(waiting).toEqual([]);
      },
      { timeout: 60_000, interval: 500 }
    );

  beforeAll(async () => {
    [app, adapter] = await Promise.all([labClient(SEARCH_PORT), connectToLab(SEARCH_PORT, direct)]);
    await app
      .db(LAB_DATABASE)
      .collection(targetOf('fruit').collection)
      .insertMany([
        { name: 'red apple', price: 3, v: [1, 0] },
        { name: 'green apple', price: 2, v: [0.9, 0.1] },
        { name: 'pear', price: 1, v: [0, 1] }
      ]);
    expect(await create(adapter, 'fruit', 'default', EVERY_FIELD)).toEqual({ kind: 'done' });
    expect(await create(adapter, 'fruit', 'vectors', VECTORS, 'vectorSearch')).toEqual({
      kind: 'done'
    });
    await untilReady('fruit');
  }, 90_000);

  afterAll(async () => {
    const db = app?.db(LAB_DATABASE);
    for (const { name } of (await db?.listCollections({}, { nameOnly: true }).toArray()) ?? []) {
      if (name.startsWith(PREFIX)) await db.dropCollection(name);
    }
    await Promise.all([adapter?.disconnect(), app?.close()]);
  });

  it('are listed with their kind and definition', async () => {
    const indexes = await indexesOf(adapter, 'fruit');
    expect(indexes).toEqual([
      expect.objectContaining({
        name: 'default',
        kind: 'search',
        status: 'READY',
        isQueryable: true,
        definitionEjson: ejsonOf(EVERY_FIELD)
      }),
      expect.objectContaining({ name: 'vectors', kind: 'vectorSearch', isQueryable: true })
    ]);
  });

  it('are an empty list for a collection without any', async () => {
    expect(await list(adapter, 'missing')).toEqual({ kind: 'listed', indexes: [] });
  });

  it('fail with the reason of the server', async () => {
    const failed = (message: RegExp) => ({
      kind: 'failed',
      message: expect.stringMatching(message)
    });
    expect(await create(adapter, 'fruit', 'default', '{ mappings: { dynamic: false } }')).toEqual(
      failed(/already exists/)
    );
    expect(await create(adapter, 'fruit', 'bad', '{ nothing: 1 }')).toEqual(failed(/required/));
    expect(await create(adapter, 'missing', 'x', EVERY_FIELD)).toEqual(failed(/does not exist/));
    expect(await drop(adapter, 'fruit', 'nope')).toEqual(failed(/no index/i));
    expect(await drop(adapter, 'fruit', '*')).toEqual(failed(/no index/i));
  });

  it('are changed, but not over the change of someone else', async () => {
    expect(await create(adapter, 'fruit', 'edited', EVERY_FIELD)).toEqual({ kind: 'done' });
    await untilReady('fruit');
    const ONE_FIELD = '{ mappings: { dynamic: false, fields: { name: { type: "string" } } } }';
    const read = ejsonOf(EVERY_FIELD);
    expect(await change(adapter, 'fruit', 'edited', ONE_FIELD, read)).toEqual({ kind: 'done' });
    const edited = async () =>
      (await indexesOf(adapter, 'fruit')).find(({ name }) => name === 'edited');
    await expect
      .poll(async () => (await edited())?.definitionEjson, { timeout: 10_000 })
      .toContain('"dynamic":false');
    await untilReady('fruit');

    expect(await change(adapter, 'fruit', 'edited', EVERY_FIELD, read)).toEqual({
      kind: 'failed',
      message: 'Someone else changed this index since it was read.'
    });
    expect((await edited())?.definitionEjson).toContain('"dynamic":false');
    expect(await change(adapter, 'fruit', 'nope', EVERY_FIELD, read)).toEqual({
      kind: 'failed',
      message: 'Someone else dropped this index since it was read.'
    });
  }, 90_000);

  it('are dropped', async () => {
    expect(await create(adapter, 'fruit', 'extra', EVERY_FIELD)).toEqual({ kind: 'done' });
    const names = async () => (await indexesOf(adapter, 'fruit')).map(({ name }) => name);
    expect(await names()).toContain('extra');
    expect(await drop(adapter, 'fruit', 'extra')).toEqual({ kind: 'done' });
    await expect.poll(names, { timeout: 30_000 }).not.toContain('extra');
  }, 40_000);

  it('cannot be changed through a read-only connection, which says so', async () => {
    const readOnly = await connectToLab(SEARCH_PORT, {
      mongoOptions: { ...direct.mongoOptions, readOnly: true }
    });
    try {
      expect(await list(readOnly, 'fruit')).toMatchObject({
        changeRefusal: 'This connection is read-only.'
      });
      expect(mongoSearchOps['mongo.createSearchIndex'].writes).toBe(true);
      expect(mongoSearchOps['mongo.updateSearchIndex'].writes).toBe(true);
      expect(mongoSearchOps['mongo.dropSearchIndex'].writes).toBe(true);
    } finally {
      await readOnly.disconnect();
    }
  });

  it.each(['before', 'after'] as const)(
    'are not said to have failed when the connection goes %s the server has the command',
    async loss => {
      const proxy = await startLossyProxy(SEARCH_PORT);
      const through = await connectToLab(proxy.port, { ...direct, connectTimeoutSec: 1 });
      try {
        proxy.loseNext('createSearchIndexes', loss, true);
        const outcome = await create(through, 'fruit', `lost_${loss}`, EVERY_FIELD);
        expect(outcome).toEqual({
          kind: 'unknown',
          message: expect.stringContaining('The index may or may not have been created.')
        });
        const names = (await indexesOf(adapter, 'fruit')).map(({ name }) => name);
        expect(names.includes(`lost_${loss}`)).toBe(loss === 'after');
      } finally {
        await through.disconnect();
        await proxy.close();
      }
    }
  );

  describe('in a preview', () => {
    const SEARCH = '{ $search: { text: { query: "apple", path: "name" } } }';

    it('are used by the stages of Search, also with stages behind them', async () => {
      const sorted = await preview(adapter, 'fruit', `[${SEARCH}, { $sort: { price: 1 } }]`);
      expect(sorted.documentEjsons).toHaveLength(2);
      expect(sorted.documentEjsons[0]).toContain('green apple');
      expect(sorted.limitedAt).toBeUndefined();

      const nearest = await preview(
        adapter,
        'fruit',
        '[{ $vectorSearch: { index: "vectors", path: "v", queryVector: [1, 0], numCandidates: 10, limit: 1 } }, { $project: { name: 1 } }]'
      );
      expect(nearest.documentEjsons).toEqual([expect.stringContaining('red apple')]);

      const counted = await preview(
        adapter,
        'fruit',
        '[{ $searchMeta: { exists: { path: "name" }, count: { type: "total" } } }]'
      );
      expect(counted.documentEjsons[0]).toContain('"3"');
      expect(counted.note).toBeUndefined();
    });

    it.each([
      '{ $search: { index: "nope", exists: { path: "name" } } }',
      '{ $searchMeta: { index: "nope", exists: { path: "name" } } }',
      '{ $vectorSearch: { index: "nope", path: "v", queryVector: [1, 0], numCandidates: 10, limit: 1 } }'
    ])('are missed by name in %s', async stage => {
      const { note } = await preview(adapter, 'fruit', `[${stage}]`);
      expect(note).toBe('This collection has no search index "nope".');
    });

    it('are not blamed when nothing matches', async () => {
      const nothing = await preview(adapter, 'fruit', `[${SEARCH}, { $match: { price: 99 } }]`);
      expect(nothing).toMatchObject({ documentEjsons: [] });
      expect(nothing.note).toBeUndefined();
    });
  });
});
