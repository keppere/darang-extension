import { randomUUID } from 'node:crypto';
import {
  BSON,
  Double,
  Int32,
  Long,
  MaxKey,
  MinKey,
  type Document,
  type MongoClient
} from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MongoFindPageRequest, MongoPageDocument } from '@ext/dialect-mongodb/shared/ops';
import type { MongoAdapter } from './MongoAdapter';
import { collectionInfo, countDocuments, findPage, readDocument } from './mongoReads';
import {
  connectToLab,
  insertNumbered,
  isLabUp,
  LAB_DATABASE as database,
  labClient,
  shardCollection,
  SLOW_FILTER,
  TOPOLOGIES
} from './testing/mongoLab';

const PREFIX = `m2b_read_${process.pid}`;
const MEGABYTE = 1024 * 1024;

const ejson = (value: object) => BSON.EJSON.stringify(value, { relaxed: false });
const idOf = (document: MongoPageDocument) =>
  JSON.stringify(
    JSON.parse(document.kind === 'document' ? document.documentEjson : document.keyEjson)._id
  );

describe.skipIf(!isLabUp).each(TOPOLOGIES)('reading from a %s', (name, port) => {
  const isSharded = name === 'sharded cluster';
  let adapter: MongoAdapter;
  let client: MongoClient;
  let root: MongoClient;
  const made: string[] = [];

  function newCollection() {
    const collection = `${PREFIX}_${randomUUID().slice(0, 8)}`;
    made.push(collection);
    return { collection, native: client.db(database).collection(collection) };
  }

  /** Every page from the first to the last. */
  async function pagesOf(req: Omit<MongoFindPageRequest, 'database'>) {
    const pages: (readonly MongoPageDocument[])[] = [];
    let start: MongoFindPageRequest['start'];
    do {
      const page = await findPage(adapter, { database, ...req, start });
      pages.push(page.documents);
      start = page.next;
    } while (start && pages.length < 100);
    return pages;
  }

  beforeAll(async () => {
    [adapter, client, root] = await Promise.all([
      connectToLab(port),
      labClient(port),
      labClient(port, 'root')
    ]);
  });

  afterAll(async () => {
    await Promise.all(made.map(collection => client.db(database).dropCollection(collection)));
    await Promise.all([adapter?.disconnect(), client?.close(), root?.close()]);
  });

  it('loses no document when _id has many types, forwards and backwards', async () => {
    const { collection, native } = newCollection();
    const ids: unknown[] = [
      new MinKey(),
      null,
      new Double(-1.5),
      ...Array.from({ length: 7 }, (_, n) => new Int32(n)),
      Long.fromString('9223372036854775807'),
      'a',
      'b',
      { z: 1, a: 2 },
      new BSON.Binary(Buffer.from('x')),
      new BSON.ObjectId(),
      false,
      true,
      new Date(5),
      new MaxKey()
    ];
    await native.insertMany(
      ids.map(_id => ({ _id }) as Document),
      { forceServerObjectId: true }
    );
    const all = (await pagesOf({ collection, limit: 1_000 })).flat().map(idOf);
    expect(all).toHaveLength(ids.length);
    for (const limit of [1, 3, 7]) {
      const forwards = await pagesOf({ collection, limit });
      expect(forwards.flat().map(idOf)).toEqual(all);
      expect(forwards.slice(0, -1).every(page => page.length === limit)).toBe(true);
      const sortEjson = '{"_id":{"$numberInt":"-1"}}';
      const backwards = await pagesOf({ collection, limit, sortEjson });
      expect(backwards.flat().map(idOf)).toEqual([...all].reverse());
    }
  });

  it('goes on after a document that was deleted meanwhile', async () => {
    const { collection, native } = newCollection();
    await native.insertMany([1, 2, 3, 4].map(_id => ({ _id }) as Document));
    const { next } = await findPage(adapter, { database, collection, limit: 2 });
    await native.deleteOne({ _id: 2 } as Document);
    const rest = await findPage(adapter, { database, collection, limit: 2, start: next });
    expect(rest.documents.map(idOf)).toEqual(['{"$numberInt":"3"}', '{"$numberInt":"4"}']);
    expect(rest.next).toBeUndefined();
  });

  it('filters, projects, sorts by another field and says when it sorts in memory', async () => {
    const { collection, native } = newCollection();
    await native.insertMany(Array.from({ length: 9 }, (_, n) => ({ n, half: n % 2 })));
    const query = {
      collection,
      limit: 2,
      filterEjson: '{"half":{"$numberInt":"0"}}',
      projectionEjson: '{"_id":{"$numberInt":"0"},"n":{"$numberInt":"1"}}',
      sortEjson: '{"n":{"$numberInt":"-1"}}'
    };
    const pages = await pagesOf(query);
    expect(pages.map(page => page.length)).toEqual([2, 2, 1]);
    expect(pages.flat().map(d => d.kind === 'document' && d.documentEjson)).toEqual(
      [8, 6, 4, 2, 0].map(n => `{"n":{"$numberInt":"${n}"}}`)
    );
    const inMemory = async () => (await findPage(adapter, { database, ...query })).sortsInMemory;
    expect(await inMemory()).toBe(true);
    await native.createIndex({ half: 1, n: 1 });
    expect(await inMemory()).toBe(false);
  });

  it('pages in _id order through a collection with a collation of its own', async () => {
    const { collection } = newCollection();
    const native = await client
      .db(database)
      .createCollection(collection, { collation: { locale: 'en', strength: 2 } });
    await native.insertMany(['b', 'A', 'c', 'D'].map(_id => ({ _id }) as Document));
    const pages = await pagesOf({ collection, limit: 1 });
    expect(pages.flat().map(idOf)).toEqual(['"A"', '"b"', '"c"', '"D"']);
  });

  it('pages through views, capped, clustered and time series collections', async () => {
    const { collection, native } = newCollection();
    await native.insertMany(Array.from({ length: 5 }, (_, n) => ({ n, at: new Date(n) })));
    const special = {
      view: { viewOn: collection, pipeline: [{ $match: {} }] },
      capped: { capped: true, size: 100_000 },
      clustered: { clusteredIndex: { key: { _id: 1 }, unique: true } },
      series: { timeseries: { timeField: 'at' } }
    };
    for (const [kind, options] of Object.entries(special)) {
      const { collection: other } = newCollection();
      const created = await client.db(database).createCollection(other, options);
      if (kind !== 'view') {
        await created.insertMany(Array.from({ length: 5 }, (_, n) => ({ n, at: new Date(n) })));
      }
      const pages = await pagesOf({ collection: other, limit: 2 });
      expect(new Set(pages.flat().map(idOf)).size, kind).toBe(5);
      const info = await collectionInfo(adapter, { database, collection: other });
      expect([info.kind, info.isCapped, info.editRefusal !== undefined], kind).toEqual(
        {
          view: ['view', false, true],
          capped: ['collection', true, true],
          clustered: ['collection', false, false],
          series: ['timeseries', false, true]
        }[kind]
      );
    }
    // Views have to be dropped before the collection they read.
    made.reverse();
  });

  it('caps a page in bytes and sends a stub for a document over 1 MB', async () => {
    const { collection, native } = newCollection();
    const text = (size: number) => 'x'.repeat(size);
    await native.insertMany([
      ...Array.from({ length: 12 }, (_, n) => ({ _id: n, text: text(0.9 * MEGABYTE) }) as Document),
      { _id: 12, text: text(15 * MEGABYTE) } as Document
    ]);
    const pages = await pagesOf({ collection, limit: 50 });
    expect(pages.map(page => page.length)).toEqual([8, 5]);
    const stub = pages[1][4];
    expect(stub).toMatchObject({ kind: 'stub', keyEjson: '{"_id":{"$numberInt":"12"}}' });
    expect(stub.byteLength).toBeGreaterThan(15 * MEGABYTE);
    const { documentEjson } = await readDocument(adapter, {
      database,
      collection,
      keyEjson: stub.kind === 'stub' ? stub.keyEjson : ''
    });
    expect(documentEjson?.length).toBeGreaterThan(15 * MEGABYTE);
  }, 30_000);

  it('reads one document by its key, and says when it is gone', async () => {
    const { collection, native } = newCollection();
    await native.insertOne({ _id: 'x', $oid: 'text', 2: 'b', 1: 'a' } as unknown as Document);
    const read = (key: object) =>
      readDocument(adapter, { database, collection, keyEjson: ejson(key) });
    expect((await read({ _id: 'x' })).documentEjson).toContain('"$darangObject":[["');
    expect(await read({ _id: 'y' })).toEqual({});
    await expect(read({ a: 1 })).rejects.toMatchObject({ code: 'MONGO_REFUSED' });
  });

  it('counts, exactly with a filter and by estimate without one', async () => {
    const { collection, native } = newCollection();
    await native.insertMany([{ a: 1 }, { a: 2 }, { a: 2 }]);
    const target = { database, collection };
    expect(await countDocuments(adapter, target)).toEqual({ count: 3, isEstimate: true });
    const filterEjson = '{"a":{"$numberInt":"2"}}';
    expect(await countDocuments(adapter, { ...target, filterEjson })).toEqual({
      count: 2,
      isEstimate: false
    });
  });

  it('counts by the collation asked for, as a page does', async () => {
    const { collection, native } = newCollection();
    await native.insertMany([{ a: 'Red' }, { a: 'red' }, { a: 'blue' }]);
    const query = { database, collection, filterEjson: '{"a":"red"}' };
    expect(await countDocuments(adapter, query)).toMatchObject({ count: 1 });
    const collationEjson = '{"locale":"en","strength":{"$numberInt":"2"}}';
    expect(await countDocuments(adapter, { ...query, collationEjson })).toMatchObject({ count: 2 });
    const page = await findPage(adapter, { ...query, collationEjson, limit: 10 });
    expect(page.documents).toHaveLength(2);
  });

  it('stops a page that takes long, and honours its time limit', async () => {
    const { collection, native } = newCollection();
    await insertNumbered(native, 2_000);
    const slow = { database, collection, limit: 1, filterEjson: ejson({ ...SLOW_FILTER, n: -1 }) };
    const everything = { ...slow, filterEjson: ejson({ $nor: [SLOW_FILTER] }) };
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 200);
    await expect(findPage(adapter, everything, abort.signal)).rejects.toMatchObject({
      code: 'MONGO_STOPPED'
    });
    await expect(findPage(adapter, { ...everything, maxTimeMs: 100 })).rejects.toMatchObject({
      code: 'MaxTimeMSExpired'
    });
    await expect(findPage(adapter, slow)).resolves.toMatchObject({ documents: [] });
  }, 20_000);

  it('describes a collection, and one that does not exist yet', async () => {
    const { collection } = newCollection();
    const validator = { $jsonSchema: { bsonType: 'object' } };
    await client.db(database).createCollection(collection, { validator });
    const info = await collectionInfo(adapter, { database, collection });
    expect(info).toMatchObject({
      kind: 'collection',
      isCapped: false,
      hasTransactions: name !== 'standalone'
    });
    expect(info.editRefusal).toBeUndefined();
    expect(JSON.parse(info.optionsEjson)).toMatchObject({ validator });
    const missing = await collectionInfo(adapter, { database, collection: `${collection}_no` });
    expect(missing).toMatchObject({ kind: 'collection', optionsEjson: '{}' });
  });

  it('refuses JavaScript for the server on a read-only connection only', async () => {
    const { collection } = newCollection();
    const target = { database, collection, limit: 1 };
    const readOnly = await connectToLab(port, { mongoOptions: { readOnly: true } });
    try {
      const filterEjson = '{"$where":"true"}';
      const projectionEjson = '{"a":{"$function":{"body":"function(){}","args":[],"lang":"js"}}}';
      await expect(findPage(readOnly, { ...target, filterEjson })).rejects.toMatchObject({
        code: 'MONGO_READ_ONLY'
      });
      await expect(findPage(readOnly, { ...target, projectionEjson })).rejects.toMatchObject({
        code: 'MONGO_READ_ONLY'
      });
      await expect(countDocuments(readOnly, { ...target, filterEjson })).rejects.toMatchObject({
        code: 'MONGO_READ_ONLY'
      });
      await expect(findPage(readOnly, target)).resolves.toMatchObject({ documents: [] });
      await expect(findPage(adapter, { ...target, filterEjson })).resolves.toBeDefined();
    } finally {
      await readOnly.disconnect();
    }
  });

  it.runIf(isSharded)(
    'keeps documents with the same _id on two shards apart',
    async () => {
      const { collection, native } = newCollection();
      await shardCollection(root, collection, { region: 1, 'x.y': 1 });
      await root.db('admin').command({
        split: `${database}.${collection}`,
        middle: { region: 'm', 'x.y': new MinKey() }
      });
      await root.db('admin').command({
        moveChunk: `${database}.${collection}`,
        find: { region: 'z', 'x.y': 1 },
        to: await otherShard(collection)
      });
      const documents = [1, 2, 3].flatMap(_id =>
        ['a', 'z'].map(region => ({ _id, region, x: { y: _id } }) as Document)
      );
      await native.insertMany(documents);
      for (const limit of [1, 2, 3, 5]) {
        const found = (await pagesOf({ collection, limit })).flat();
        expect(found, `limit ${limit}`).toHaveLength(documents.length);
        expect(new Set(found.map(d => JSON.stringify(d))).size).toBe(documents.length);
      }
      const info = await collectionInfo(adapter, { database, collection });
      expect(info).toMatchObject({ shardKey: ['region', 'x.y'], hasTransactions: true });
      const read = await readDocument(adapter, {
        database,
        collection,
        keyEjson: ejson({ _id: 2, region: 'z', x: { y: 2 } })
      });
      expect(read.documentEjson).toContain('"region":"z"');
    },
    30_000
  );

  async function otherShard(collection: string): Promise<string> {
    const config = root.db('config');
    const primary = await config.collection('databases').findOne({ _id: database as never });
    const chunk = await config
      .collection('collections')
      .findOne({ _id: `${database}.${collection}` as never });
    const owner = await config.collection('chunks').findOne({ uuid: chunk?.uuid });
    const shards = await config.collection('shards').find().toArray();
    const other = shards.find(({ _id }) => String(_id) !== (owner?.shard ?? primary?.primary));
    return String(other?._id);
  }
});
