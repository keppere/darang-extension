import {
  Binary,
  BSONRegExp,
  Decimal128,
  Double,
  Int32,
  Long,
  ObjectId,
  Timestamp,
  type Document,
  type MongoClient
} from 'mongodb';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mongoValueText, parseTestValue } from './testing/values';
import type {
  MongoCollectionDefinition,
  MongoSchemaAnalysis
} from '@ext/dialect-mongodb/shared/schemaOps';
import type { MongoCreateIndexRequest } from '@ext/dialect-mongodb/shared/indexOps';
import { writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import type { MongoAdapter } from './MongoAdapter';
import { mongoIndexOps } from './ops.indexes';
import { mongoSchemaOps } from './ops.schema';
import { readRaw } from './schemaAnalysis';
import {
  connectToLab,
  insertNumbered,
  isLabUp,
  LAB_DATABASE,
  labClient,
  shardCollection,
  SLOW_FILTER,
  TOPOLOGIES
} from './testing/mongoLab';

// Changing collections on a sharded 7.0 takes seconds when other tests run beside it.
vi.setConfig({ testTimeout: 30_000 });

const PREFIX = `m5_${process.pid}`;
const nameOf = (what: string) => `${PREFIX}_${what}`;
const target = (what: string) => ({ database: LAB_DATABASE, collection: nameOf(what) });
const never = new AbortController().signal;
const ejson = (text: string) => writeEjson(parseTestValue(text));

const analyse = (adapter: MongoAdapter, what: string, budget: 'small' | 'full', signal = never) =>
  mongoSchemaOps['mongo.analyseSchema'].run(adapter, { ...target(what), budget }, { signal });

const newIndex = (
  what: string,
  overrides: Partial<MongoCreateIndexRequest>
): MongoCreateIndexRequest => ({
  ...target(what),
  keys: [{ field: 'n', kind: 'asc' }],
  isUnique: false,
  isSparse: false,
  isHidden: false,
  ...overrides
});

const listOf = (adapter: MongoAdapter, what: string) =>
  mongoIndexOps['mongo.listIndexes'].run(adapter, target(what), { signal: never });

const pathsOf = ({ schema }: MongoSchemaAnalysis) => schema.fields.map(({ path }) => path);

/** The commands the server ran on a collection while `work` did, from its profiler. */
async function profiled(
  root: MongoClient,
  collection: string,
  work: () => Promise<unknown>
): Promise<Document[]> {
  const db = root.db(LAB_DATABASE);
  const since = new Date();
  // Without the filter the other tests of this database push the records out of the small collection that holds them.
  await db.command({ profile: 1, filter: { ns: `${LAB_DATABASE}.${collection}` } });
  try {
    await work();
  } finally {
    await db.command({ profile: 0, filter: 'unset' });
  }
  const ns = `${LAB_DATABASE}.${collection}`;
  return db
    .collection('system.profile')
    .find({ ns, ts: { $gte: since } })
    .toArray();
}

describe.skipIf(!isLabUp).each(TOPOLOGIES)('schema and index ops on a %s', (topology, port) => {
  let app: MongoClient;
  let root: MongoClient;
  let adapter: MongoAdapter;
  let admin: MongoAdapter;
  const isSharded = topology === 'sharded cluster';

  beforeAll(async () => {
    [app, root, adapter, admin] = await Promise.all([
      labClient(port),
      labClient(port, 'root'),
      connectToLab(port),
      connectToLab(port, { user: 'root' })
    ]);
    const db = app.db(LAB_DATABASE);
    if (isSharded) await shardCollection(root, nameOf('large'), { _id: 'hashed' });
    await insertNumbered(db.collection(nameOf('large')), 2_500);
    await insertNumbered(db.collection(nameOf('small')), 150);
    await db.createCollection(nameOf('view'), {
      viewOn: nameOf('large'),
      pipeline: [{ $match: { n: { $gte: 10 } } }]
    });
  }, 60_000);

  afterAll(async () => {
    const db = root?.db(LAB_DATABASE);
    const collections = await db?.listCollections({ name: { $regex: `^${PREFIX}` } }).toArray();
    for (const { name } of collections ?? []) await db.dropCollection(name);
    await Promise.all([adapter?.disconnect(), admin?.disconnect(), app?.close(), root?.close()]);
  });

  // ── Schema ──

  it('samples a large collection, and reads the first documents of a small one or a view', async () => {
    const large = await analyse(adapter, 'large', 'small');
    expect(large).toMatchObject({ source: 'sample', total: 2_500, budget: 'small' });
    expect(large.schema.documentCount).toBe(100);

    // 2,500 documents are fewer than 20 times the full budget.
    expect(await analyse(adapter, 'large', 'full')).toMatchObject({ source: 'first' });
    expect(await analyse(adapter, 'small', 'small')).toMatchObject({ source: 'first', total: 150 });

    const view = await analyse(adapter, 'view', 'small');
    expect(view).toMatchObject({ source: 'first', schema: { documentCount: 100 } });
    expect(view.total).toBeUndefined();
  });

  it.skipIf(isSharded)('never sends $sample for a small collection', async () => {
    const operations = await profiled(root, nameOf('small'), () =>
      analyse(adapter, 'small', 'small')
    );
    expect(operations.length).toBeGreaterThan(0);
    expect(JSON.stringify(operations.map(({ command }) => command as Document))).not.toContain(
      '$sample'
    );
    expect(operations.some(({ hasSortStage }) => hasSortStage === true)).toBe(false);
  });

  it('stops at the size limit of its budget, after at least one document', async () => {
    const body = 'x'.repeat(900 * 1024);
    const documents = Array.from({ length: 5 }, (_, n) => ({ n, body }));
    await app.db(LAB_DATABASE).collection(nameOf('heavy')).insertMany(documents);
    const analysis = await analyse(adapter, 'heavy', 'small');
    expect(analysis.cutBy).toBe('size');
    expect(analysis.schema.documentCount).toBe(2);
  });

  it('adds the fields of the validator', async () => {
    await app.db(LAB_DATABASE).createCollection(nameOf('checked'), {
      validator: { $jsonSchema: { properties: { rare: { bsonType: 'date' } } } }
    });
    await app.db(LAB_DATABASE).collection(nameOf('checked')).insertOne({ common: 1 });
    const analysis = await analyse(adapter, 'checked', 'full');
    expect(pathsOf(analysis)).toEqual(['_id', 'common', 'rare']);
    expect(analysis.hasValidator).toBe(true);
  });

  it('can be stopped, and the connection works on', async () => {
    const db = app.db(LAB_DATABASE);
    await db.createCollection(nameOf('slow'), {
      viewOn: nameOf('large'),
      pipeline: [{ $match: SLOW_FILTER }, { $sort: { n: -1 } }]
    });
    const stop = new AbortController();
    const analysis = analyse(adapter, 'slow', 'full', stop.signal);
    setTimeout(() => stop.abort(), 200);
    await expect(analysis).rejects.toMatchObject({ code: 'MONGO_STOPPED' });
    expect((await analyse(adapter, 'small', 'small')).schema.documentCount).toBe(100);
  });

  it('gives the host its columns and indexes', async () => {
    const [columns, viewColumns] = await Promise.all([
      adapter.getColumns(LAB_DATABASE, nameOf('small')),
      adapter.getColumns(LAB_DATABASE, nameOf('view'))
    ]);
    expect(columns).toMatchObject([
      { name: '_id', type: 'ObjectId', isPrimaryKey: true, nullable: false },
      { name: 'n', type: 'int32', isPrimaryKey: false }
    ]);
    expect(viewColumns.map(({ name }) => name)).toEqual(['_id', 'n']);
    expect(await adapter.getIndexes(LAB_DATABASE, nameOf('small'))).toMatchObject([
      { name: '_id_', columns: ['_id'], unique: true, type: 'btree' }
    ]);
  });

  // ── Raw BSON ──

  it('reads every type from raw BSON', async () => {
    const collection = app.db(LAB_DATABASE).collection<Document>(nameOf('types'));
    const oid = '65f0c1a2b3c4d5e6f7a8b9c0';
    await collection.insertOne(
      new Map<string, unknown>([
        ['_id', new Int32(1)],
        ['10', new Double(1)],
        ['9', Long.fromString('9223372036854775807')],
        ['decimal', Decimal128.fromString('1.50')],
        ['negativeZero', new Double(-0)],
        ['date', new Date(0)],
        ['oid', ObjectId.createFromHexString(oid)],
        ['binary', new Binary(Buffer.from('hi'), 0)],
        ['regex', new BSONRegExp('^a/b', 'i')],
        ['timestamp', new Timestamp({ t: 5, i: 6 })],
        ['nested', new Map<string, unknown>([['__proto__', [true, null, 'é\0x']]])]
      ]) as unknown as Document
    );
    const [raw] = await collection.find({}, { raw: true }).toArray();
    expect(mongoValueText(readRaw(raw))).toBe(
      '{ _id: 1, "10": 1.0, "9": NumberLong("9223372036854775807"), decimal: NumberDecimal("1.50"), ' +
        'negativeZero: -0.0, date: ISODate("1970-01-01T00:00:00.000Z"), ' +
        `oid: ObjectId("${oid}"), binary: BinData(0, "aGk="), regex: BSONRegExp("^a/b", "i"), ` +
        'timestamp: Timestamp({ t: 5, i: 6 }), nested: { "__proto__": [true, null, "é\\u0000x"] } }'
    );
  });

  // ── Collections ──

  it('creates every kind of collection, renames and drops them', async () => {
    const create = (what: string, definition: MongoCollectionDefinition) =>
      mongoSchemaOps['mongo.createCollection'].run(
        adapter,
        { ...target(what), definition },
        { signal: never }
      );
    await create('new_plain', { kind: 'plain' });
    // The server itself answers ok here, as nothing about the collection differs.
    await expect(create('new_plain', { kind: 'plain' })).rejects.toThrow(
      `There is already a collection or view named "${nameOf('new_plain')}" in ${LAB_DATABASE}.`
    );
    await create('new_capped', { kind: 'capped', sizeBytes: 4096, maxDocuments: 10 });
    await create('new_series', {
      kind: 'timeseries',
      timeField: 'at',
      metaField: 'sensor',
      granularity: 'minutes',
      expireAfterSeconds: 3600
    });
    await create('new_view', {
      kind: 'view',
      source: nameOf('small'),
      pipelineEjson: ejson('[{ $match: { n: { $lt: 5 } } }]')
    });
    const db = app.db(LAB_DATABASE);
    const created = await db.listCollections({ name: { $regex: `^${PREFIX}_new_` } }).toArray();
    const optionsOf = Object.fromEntries(
      created.map(info => [info.name.replace(`${PREFIX}_new_`, ''), info])
    );
    expect(optionsOf.plain).toMatchObject({ type: 'collection' });
    expect(optionsOf.capped).toMatchObject({ options: { capped: true, size: 4096, max: 10 } });
    expect(optionsOf.series).toMatchObject({
      type: 'timeseries',
      options: {
        expireAfterSeconds: 3600,
        timeseries: { timeField: 'at', metaField: 'sensor', granularity: 'minutes' }
      }
    });
    expect(await db.collection(nameOf('new_view')).countDocuments()).toBe(5);

    await mongoSchemaOps['mongo.renameCollection'].run(
      adapter,
      { ...target('new_plain'), newName: nameOf('new_name') },
      { signal: never }
    );
    await expect(
      mongoSchemaOps['mongo.renameCollection'].run(
        adapter,
        { ...target('new_name'), newName: nameOf('small') },
        { signal: never }
      )
    ).rejects.toMatchObject({
      code: 'MONGO_REFUSED',
      message: expect.stringContaining('There is already a collection or view named') as string
    });
    for (const what of ['new_name', 'new_capped', 'new_series', 'new_view']) {
      await mongoSchemaOps['mongo.dropCollection'].run(adapter, target(what), { signal: never });
    }
    expect(await db.listCollections({ name: { $regex: `^${PREFIX}_new_` } }).toArray()).toEqual([]);
  });

  it('refuses a view that writes or runs JavaScript, at any depth', async () => {
    for (const pipeline of [
      '[{ $out: "stolen" }]',
      '[{ $lookup: { from: "a", as: "b", pipeline: [{ $match: { $where: "1" } }] } }]'
    ]) {
      await expect(
        mongoSchemaOps['mongo.createCollection'].run(
          adapter,
          {
            ...target('bad_view'),
            definition: { kind: 'view', source: nameOf('small'), pipelineEjson: ejson(pipeline) }
          },
          { signal: never }
        )
      ).rejects.toMatchObject({ code: 'MONGO_UNSUPPORTED' });
    }
  });

  // ── Indexes ──

  it('creates an index with its options and lists it with its size', async () => {
    await app.db(LAB_DATABASE).collection(nameOf('indexed')).insertOne({ n: 1, name: 'a' });
    const request = newIndex('indexed', {
      keys: [
        { field: 'name', kind: 'asc' },
        { field: '0', kind: 'desc' }
      ],
      isUnique: true,
      partialFilterEjson: ejson('{ n: { $gt: 5 } }'),
      collationEjson: ejson('{ locale: "en", strength: 2 }')
    });
    const create = () =>
      mongoIndexOps['mongo.createIndex'].run(adapter, request, { signal: never });
    expect(await create()).toEqual({ name: 'name_1_0_-1', existed: false });
    expect(await create()).toEqual({ name: 'name_1_0_-1', existed: true });
    await mongoIndexOps['mongo.createIndex'].run(
      adapter,
      newIndex('indexed', {
        name: 'forget',
        keys: [{ field: 'at', kind: 'asc' }],
        isSparse: true,
        isHidden: true,
        expireAfterSeconds: 60
      }),
      { signal: never }
    );
    await mongoIndexOps['mongo.createIndex'].run(
      adapter,
      newIndex('indexed', {
        keys: [
          { field: 'title', kind: 'text' },
          { field: 'body', kind: 'text' }
        ]
      }),
      { signal: never }
    );

    const { indexes, useUnavailable, changeRefusal } = await listOf(adapter, 'indexed');
    expect(changeRefusal).toBeUndefined();
    const [id, compound, ttl, text] = indexes;
    expect(id).toMatchObject({ name: '_id_', protection: expect.stringContaining('_id') });
    expect(compound).toMatchObject({
      keys: [
        { field: 'name', direction: '1' },
        { field: '0', direction: '-1' }
      ],
      isUnique: true,
      partialFilterEjson: '{"n":{"$gt":{"$numberInt":"5"}}}',
      sizeBytes: expect.any(Number)
    });
    expect(compound.collationEjson).toContain('"locale":"en"');
    expect(ttl).toMatchObject({ isSparse: true, isHidden: true, expireAfterSeconds: 60 });
    expect(text.keys.map(({ field }) => field).sort()).toEqual(['body', 'title']);
    // `readWrite` has no privilege for `$indexStats`.
    expect(useUnavailable).toBe(
      'The use of the indexes is not shown: it needs a role that allows it, such as clusterMonitor.'
    );
    expect(indexes.every(({ use }) => use === undefined)).toBe(true);
  });

  it('shows how often an index was used to a user who may see it', async () => {
    const collection = app.db(LAB_DATABASE).collection(nameOf('small'));
    await collection.createIndex({ n: 1 });
    await collection.find({ n: 5 }).toArray();
    const { indexes, useUnavailable } = await listOf(admin, 'small');
    expect(useUnavailable).toBeUndefined();
    const used = indexes.find(({ name }) => name === 'n_1');
    expect(used?.use?.operations).toBeGreaterThan(0);
    expect(used?.use?.sinceMs).toBeGreaterThan(0);
  });

  it('says that a collection is gone instead of showing an empty schema', async () => {
    await expect(analyse(adapter, 'dropped', 'full')).rejects.toThrow(
      `There is no collection "${nameOf('dropped')}".`
    );
    // What completion asks for on its own needs no error.
    expect((await analyse(adapter, 'dropped', 'small')).schema.documentCount).toBe(0);
  });

  it('hides, shows again and drops an index, but never the one on _id', async () => {
    await app.db(LAB_DATABASE).collection(nameOf('hide')).createIndex({ n: 1 });
    const hide = (index: string, isHidden: boolean) =>
      mongoIndexOps['mongo.setIndexHidden'].run(
        admin,
        { ...target('hide'), index, isHidden },
        { signal: never }
      );
    const drop = (index: string) =>
      mongoIndexOps['mongo.dropIndex'].run(
        adapter,
        { ...target('hide'), index },
        { signal: never }
      );
    const names = async () =>
      (await listOf(adapter, 'hide')).indexes.map(
        ({ name, isHidden }) => name + (isHidden ? ' hidden' : '')
      );
    await hide('n_1', true);
    expect(await names()).toEqual(['_id_', 'n_1 hidden']);
    await hide('n_1', false);
    await drop('n_1');
    expect(await names()).toEqual(['_id_']);
    // Up to 8.0 the server refuses an index that is gone. 9.0 says nothing of it.
    const { version } = await root.db('admin').command({ buildInfo: 1 });
    expect(await drop('n_1')).toEqual({ wasGone: parseInt(version, 10) < 9 });
    await expect(hide('n_1', true)).rejects.toThrow('There is no index "n_1".');
    await expect(hide('_id_', true)).rejects.toMatchObject({ code: 'MONGO_UNSUPPORTED' });
    await expect(drop('_id_')).rejects.toMatchObject({ code: 'MONGO_UNSUPPORTED' });
  });

  it('refuses a partial filter with JavaScript', async () => {
    const request = newIndex('small', { partialFilterEjson: ejson('{ $where: "sleep(1)" }') });
    await expect(
      mongoIndexOps['mongo.createIndex'].run(adapter, request, { signal: never })
    ).rejects.toMatchObject({ code: 'MONGO_UNSUPPORTED' });
  });

  // ── Databases ──

  it('drops a database, but not one of the server and none on a read-only connection', async () => {
    const database = `${PREFIX}_db`;
    await root.db(database).collection('a').insertOne({ n: 1 });
    const readOnly = await connectToLab(port, { user: 'root', mongoOptions: { readOnly: true } });
    try {
      await expect(readOnly.dropDatabase(database)).rejects.toMatchObject({ code: 'EREADONLY' });
      const { changeRefusal } = await listOf(readOnly, 'small');
      expect(changeRefusal).toBe('This connection is read-only.');
    } finally {
      await readOnly.disconnect();
    }
    await expect(admin.dropDatabase('config')).rejects.toMatchObject({ code: 'MONGO_UNSUPPORTED' });
    await admin.dropDatabase(database);
    expect(await admin.getDatabases()).not.toContain(database);
  });
});
