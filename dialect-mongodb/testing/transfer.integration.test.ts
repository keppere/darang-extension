import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BSON, type Collection, type Document, type MongoClient } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import type {
  ExistingIdRule,
  MongoExportFormat,
  MongoExportSource,
  MongoFileLayout
} from '@ext/dialect-mongodb/shared/transfer/ops';
import { readBson } from '@ext/dialect-mongodb/worker/bsonReader';
import type { MongoAdapter } from '@ext/dialect-mongodb/worker/MongoAdapter';
import {
  connectToLab,
  hasShardedLab,
  isLabUp,
  LAB_DATABASE as database,
  labClient,
  SHARDED,
  shardCollection,
  SLOW_FILTER,
  TOPOLOGIES
} from '@ext/dialect-mongodb/worker/testing/mongoLab';
import { runMongoJob, type JobRunOptions } from './transferLab';

const PREFIX = `m12_transfer_${process.pid}`;
const READ_ONLY = { mongoOptions: { readOnly: true } } as Partial<ConnectionConfig>;
const LINES: MongoExportFormat = { kind: 'lines', isRelaxed: false };
const WHOLE: MongoExportSource = { kind: 'find' };
const {
  Binary,
  BSONRegExp,
  BSONSymbol,
  Code,
  Decimal128,
  Double,
  Int32,
  Long,
  MaxKey,
  MinKey,
  ObjectId,
  Timestamp
} = BSON;

const VALUES: Record<string, unknown> = {
  int: new Int32(5),
  long: Long.fromString('5'),
  longest: Long.fromString('-9223372036854775808'),
  double: new Double(5),
  tiny: new Double(5e-324),
  nan: new Double(NaN),
  infinity: new Double(-Infinity),
  negativeZero: new Double(-0),
  decimal: Decimal128.fromString('1.10'),
  decimalNaN: Decimal128.fromString('NaN'),
  text: '=1+1 "é𝄞"\r\n\u2028\u0000',
  bool: true,
  null: null,
  date: new Date(5),
  oldDate: new Date(-62_135_596_800_000),
  objectId: new ObjectId(),
  binary: new Binary(Buffer.from('hi'), 0),
  empty: new Binary(Buffer.alloc(0), 128),
  uuid: new Binary(Buffer.alloc(16, 7), 4),
  regex: new BSONRegExp('^a/"', 'im'),
  timestamp: new Timestamp({ t: 4_294_967_295, i: 1 }),
  code: new Code('x'),
  scoped: new Code('x', { a: new Int32(1) }),
  symbol: new BSONSymbol('s'),
  minKey: new MinKey(),
  maxKey: new MaxKey(),
  array: [new Int32(1), [], {}],
  dbRef: { $ref: 'other', $id: new ObjectId(), $db: 'x' }
};

const AWKWARD: Document[] = [
  // Names that mean something in Extended JSON, JavaScript or a path.
  { _id: 'names', v: { $oid: 'x', $date: 1 }, '': 1, 'a.b': 2, constructor: 3, $numberInt: '5' },
  new Map<string, unknown>([
    ['_id', 'proto'],
    ['__proto__', 1],
    ['2', 'b'],
    ['1', 'a']
  ]),
  { _id: { b: 1, a: [2] } },
  { _id: null },
  { _id: Long.fromString('7') }
];

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'mongo-transfer-'));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

describe.runIf(isLabUp).each(TOPOLOGIES)('import and export on a %s', (_name, port) => {
  let adapter: MongoAdapter;
  let client: MongoClient;
  let source: Collection;
  let target: Collection;
  let filePath: string;
  const made: string[] = [];
  let count = 0;

  const newCollection = (): Collection => {
    const name = `${PREFIX}_${++count}`;
    made.push(name);
    return client.db(database).collection(name);
  };
  const raw = async (collection: Collection) => {
    const found = await collection.find({}, { raw: true, sort: { _id: 1 } }).toArray();
    return found.map(bytes => Buffer.from(bytes as unknown as Uint8Array).toString('hex'));
  };
  const runExport = (
    from: Collection,
    format: MongoExportFormat = LINES,
    query: MongoExportSource = WHOLE,
    options?: JobRunOptions
  ) => {
    const req = { database, collection: from.collectionName, source: query, format, filePath };
    return runMongoJob(adapter, 'mongo.export', req, options);
  };
  const runImport = (
    into: Collection,
    layout: MongoFileLayout = { kind: 'lines' },
    existingIds: ExistingIdRule = 'report',
    options?: JobRunOptions,
    isNewCollection = true
  ) => {
    const req = {
      database,
      collection: into.collectionName,
      filePath,
      layout,
      existingIds,
      isNewCollection
    };
    return runMongoJob(adapter, 'mongo.import', req, options);
  };
  const counts = (result: Awaited<ReturnType<typeof runImport>>) => {
    const { outcome, written, skipped, rejected, unconfirmed } = result;
    return { outcome, written, skipped, rejected, unconfirmed };
  };

  beforeAll(async () => {
    [adapter, client] = await Promise.all([connectToLab(port), labClient(port)]);
  });
  beforeEach(() => {
    source = newCollection();
    target = newCollection();
    filePath = join(folder, `${count}.txt`);
  });
  afterAll(async () => {
    await Promise.all(made.map(name => client.db(database).dropCollection(name)));
    await Promise.all([adapter?.disconnect(), client?.close()]);
  });

  it.each(['lines', 'array'] as const)(
    'brings every BSON type back as it was, from %s',
    async kind => {
      const documents: Document[] = [
        ...Object.entries(VALUES).map(([type, v]) => ({ _id: type, v, nest: [{ v }] })),
        ...AWKWARD
      ];
      await source.insertMany(documents, { forceServerObjectId: true });
      const exported = await runExport(source, { kind, isRelaxed: false });
      expect(exported).toMatchObject({ outcome: 'finished', documents: documents.length });
      expect(counts(await runImport(target, { kind }))).toEqual({
        outcome: 'finished',
        written: documents.length,
        skipped: 0,
        rejected: 0,
        unconfirmed: 0
      });
      expect(await raw(target)).toEqual(await raw(source));
    }
  );

  it('exports a filter with its sort and projection, and the result of an aggregation', async () => {
    await source.insertMany([1, 2, 3, 4].map(n => ({ _id: n, n, x: 'y' }) as Document));
    const query: MongoExportSource = {
      kind: 'find',
      filterEjson: '{"n":{"$gt":{"$numberInt":"1"}}}',
      sortEjson: '{"n":{"$numberInt":"-1"}}',
      projectionEjson: '{"n":{"$numberInt":"1"},"_id":{"$numberInt":"0"}}'
    };
    await runExport(source, { kind: 'lines', isRelaxed: true }, query);
    expect(await readFile(filePath, 'utf8')).toBe('{"n":4}\n{"n":3}\n{"n":2}\n');

    const pipelineEjson = writeEjson(
      readBson(BSON.serialize({ p: [{ $group: { _id: null, sum: { $sum: '$n' } } }] }))
        .entries[0][1]
    );
    await runExport(
      source,
      { kind: 'array', isRelaxed: true },
      { kind: 'aggregate', pipelineEjson }
    );
    expect(await readFile(filePath, 'utf8')).toBe('[\n{"_id":null,"sum":10}\n]\n');

    const writing = await runExport(source, LINES, {
      kind: 'aggregate',
      pipelineEjson: `[{"$out":"${target.collectionName}"}]`
    });
    expect(writing).toMatchObject({
      outcome: 'failed',
      message: expect.stringContaining('An export only reads')
    });
  });

  it('goes through CSV and back with the types of the columns', async () => {
    await source.insertMany([
      { _id: 1, name: '=SUM(A1)', address: { city: 'Cáceres, "x"' }, tags: ['a', 1] },
      { _id: 2, name: 'b\nc', price: 1.5 }
    ] as Document[]);
    await runExport(source, {
      kind: 'csv',
      fields: ['_id', 'name', 'address.city', 'tags', 'price'],
      delimiter: ',',
      hasHeader: true
    });
    expect(await readFile(filePath, 'utf8')).toBe(
      '_id,name,address.city,tags,price\r\n' +
        '1,\'=SUM(A1),"Cáceres, ""x""","[""a"",1]",\r\n' +
        '2,"b\nc",,,1.5\r\n'
    );
    const preview = await runMongoJob(adapter, 'mongo.importPreview', { filePath });
    expect(preview.csv?.columns).toEqual([
      { name: '_id', type: 'int' },
      { name: 'name', type: 'string' },
      { name: 'address.city', type: 'string' },
      { name: 'tags', type: 'json' },
      { name: 'price', type: 'double' }
    ]);
    const { delimiter, hasHeader, columns } = preview.csv!;
    const layout = {
      kind: 'csv',
      delimiter,
      hasHeader,
      columns,
      emptyCells: 'omit',
      isUnguarding: preview.csv!.hasGuards
    } as const;
    expect(counts(await runImport(target, layout))).toMatchObject({ written: 2, rejected: 0 });
    // As it was before the export.
    expect(await target.findOne({ _id: 1 as never })).toMatchObject({ name: '=SUM(A1)' });
    expect(await target.findOne({ _id: 2 as never })).toEqual({ _id: 2, name: 'b\nc', price: 1.5 });
  });

  it('reports, skips or replaces a document whose _id is there', async () => {
    await target.insertMany([
      { _id: 1, old: true },
      { _id: 3, old: true }
    ] as Document[]);
    // 1.0 is the same `_id` as 1 for the server.
    await writeFile(
      filePath,
      '{"_id":{"$numberDouble":"1.0"},"new":1}\n{"_id":2,"new":1}\n\n{"_id":3,"new":1}\n{"new":1}\n'
    );
    const lines: MongoFileLayout = { kind: 'lines' };

    const reported = await runImport(target, lines, 'report', {}, false);
    expect(counts(reported)).toMatchObject({ written: 2, skipped: 0, rejected: 2 });
    expect(reported.rejections.map(({ line }) => line)).toEqual([1, 4]);
    expect(reported.rejections[0].reason).toContain('duplicate key');

    const skipped = await runImport(target, lines, 'skip', {}, false);
    expect(counts(skipped)).toMatchObject({ written: 1, skipped: 3, rejected: 0 });
    expect(await target.countDocuments({ old: true })).toBe(2);

    const replaced = await runImport(target, lines, 'replace', {}, false);
    expect(counts(replaced)).toMatchObject({ written: 4, skipped: 0, rejected: 0 });
    expect(await target.countDocuments({ old: true })).toBe(0);
    expect(await target.countDocuments({ _id: { $in: [1, 2, 3] } } as never)).toBe(3);
  });

  it('reports each document the server refuses and writes the others', async () => {
    await client.db(database).createCollection(target.collectionName, {
      validator: { n: { $gte: 0 } }
    });
    await writeFile(filePath, '{"n":1}\n{"n":-1}\nnonsense\n{"n":2,"n":3}\n{"n":4}\n');
    for (const rule of ['report', 'skip', 'replace'] as const) {
      const result = await runImport(target, { kind: 'lines' }, rule, {}, false);
      expect(counts(result)).toMatchObject({ outcome: 'finished', written: 2, rejected: 3 });
      expect([...result.rejections].sort((a, b) => a.line - b.line)).toEqual([
        { line: 2, reason: expect.stringContaining('validation') },
        { line: 3, reason: 'Expected a JSON value (character 1).' },
        { line: 4, reason: 'It has the field "n" twice.' }
      ]);
    }
  });

  it('writes the deepest document the server takes, and one of nearly 16 MB', async () => {
    const levels = 180;
    const deep = `${'{"a":'.repeat(levels)}1${'}'.repeat(levels)}`;
    const large = `{"a":"${'x'.repeat(16 * 1024 * 1024 - 60)}"}`;
    await writeFile(filePath, `${deep}\n{"a":1}\n${large}\n`);
    const result = await runImport(target);
    expect(result.rejections).toEqual([]);
    expect(counts(result)).toMatchObject({ written: 3, rejected: 0, unconfirmed: 0 });
  });

  it('stops an export on the server and leaves no file', async () => {
    await source.insertMany(Array.from({ length: 5_000 }, (_, n) => ({ n })));
    const stop = new AbortController();
    const slow: MongoExportSource = {
      kind: 'find',
      filterEjson: writeEjson(readBson(BSON.serialize(SLOW_FILTER)))
    };
    setTimeout(() => stop.abort(), 300);
    const started = Date.now();
    const result = await runExport(source, LINES, slow, { signal: stop.signal });
    expect(result.outcome).toBe('stopped');
    expect(Date.now() - started).toBeLessThan(5_000);
    expect((await readdir(folder)).filter(name => name.includes(`${count}.txt`))).toEqual([]);
  });

  it('stops an import and counts what is written', async () => {
    await writeFile(filePath, '{"a":1}\n'.repeat(20_000));
    const stop = new AbortController();
    let batches = 0;
    const result = await runImport(target, { kind: 'lines' }, 'report', {
      signal: stop.signal,
      afterOp: op => {
        if (op === 'mongo.importBatch' && ++batches === 3) stop.abort();
      }
    });
    expect(counts(result)).toEqual({
      outcome: 'stopped',
      written: 3_000,
      skipped: 0,
      rejected: 0,
      unconfirmed: 0
    });
    expect(await target.countDocuments()).toBe(3_000);
  });

  it('refuses views, system collections, the databases of the server and read-only connections', async () => {
    await source.insertOne({ a: 1 });
    const view = newCollection();
    await client.db(database).createCollection(view.collectionName, {
      viewOn: source.collectionName,
      pipeline: []
    });
    await writeFile(filePath, '{"a":1}\n');
    await expect(runImport(view, undefined, 'report', {}, false)).rejects.toThrow('is a view');
    const into = (into: string, collection: string) =>
      runMongoJob(adapter, 'mongo.import', {
        database: into,
        collection,
        filePath,
        layout: { kind: 'lines' },
        existingIds: 'report',
        isNewCollection: true
      });
    await expect(into(database, 'system.users')).rejects.toThrow('System collections');
    await expect(into('config', 'x')).rejects.toThrow('belongs to the server itself');
    await expect(into('local', 'x')).rejects.toThrow('belongs to the server itself');
    await expect(into(database, source.collectionName)).rejects.toThrow('already');
    const readOnly = await connectToLab(port, READ_ONLY);
    try {
      const refused = runMongoJob(readOnly, 'mongo.import', {
        database,
        collection: target.collectionName,
        filePath,
        layout: { kind: 'lines' },
        existingIds: 'report',
        isNewCollection: true
      });
      await expect(refused).rejects.toThrow('read-only');
    } finally {
      await readOnly.disconnect();
    }
    // The view itself can be exported.
    expect(await runExport(view)).toMatchObject({ outcome: 'finished', documents: 1 });
  });
});

describe.runIf(hasShardedLab)('import into a collection sharded by another field', () => {
  it('finds the documents to replace by _id and shard key', { timeout: 30_000 }, async () => {
    const collection = `${PREFIX}_sharded`;
    const [adapter, client, root] = await Promise.all([
      connectToLab(SHARDED),
      labClient(SHARDED),
      labClient(SHARDED, 'root')
    ]);
    try {
      await shardCollection(root, collection, { region: 1 });
      const native = client.db(database).collection(collection);
      await native.insertOne({ _id: 1, region: 'eu', v: 1 } as Document);
      const filePath = join(folder, 'sharded.txt');
      await writeFile(filePath, '{"_id":1,"region":"eu","v":2}\n{"_id":2,"region":"us"}\n');
      const result = await runMongoJob(adapter, 'mongo.import', {
        database,
        collection,
        filePath,
        layout: { kind: 'lines' },
        existingIds: 'replace',
        isNewCollection: false
      });
      expect(result).toMatchObject({ written: 2, rejected: 0, unconfirmed: 0 });
      expect(await native.find({}, { sort: { _id: 1 } }).toArray()).toEqual([
        { _id: 1, region: 'eu', v: 2 },
        { _id: 2, region: 'us' }
      ]);
    } finally {
      await client.db(database).dropCollection(collection);
      await Promise.all([adapter.disconnect(), client.close(), root.close()]);
    }
  });
});
