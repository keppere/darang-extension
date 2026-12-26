import type { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorMessage } from '@shared/utils/errors';
import { writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import type { MongoAdapter } from './MongoAdapter';
import { mongoIndexOps } from './ops.indexes';
import { mongoPipelineOps } from './ops.pipeline';
import { mongoSchemaOps } from './ops.schema';
import { mongoSearchOps } from './ops.search';
import { connectToLab, isLabUp, LAB_DATABASE, labClient, TOPOLOGIES } from './testing/mongoLab';
import { parseTestValue } from './testing/values';
import { mongoWorkerOps } from './ops';

const SECRET = 'a value of the user';
/** The login of the tests may use `lab` only, so every command here is refused. */
const target = { database: 'no_such_database', collection: 'orders' };
const options = { signal: new AbortController().signal };
const ejson = (text: string) => writeEjson(parseTestValue(text));

/** What an op says, whether it throws or answers. */
async function said(asked: Promise<unknown>): Promise<string> {
  try {
    return JSON.stringify(await asked);
  } catch (err) {
    return errorMessage(err);
  }
}

describe.skipIf(!isLabUp).each(TOPOLOGIES)('the errors of a %s', (_topology, port) => {
  let adapter: MongoAdapter;

  beforeAll(async () => {
    adapter = await connectToLab(port);
  });
  afterAll(() => adapter?.disconnect());

  const refused: readonly [string, () => Promise<unknown>][] = [
    [
      'createIndexes',
      () =>
        mongoIndexOps['mongo.createIndex'].run(
          adapter,
          {
            ...target,
            keys: [{ field: 'a', kind: 'asc' }],
            isUnique: false,
            isSparse: false,
            isHidden: false,
            partialFilterEjson: ejson(`{ a: "${SECRET}" }`)
          },
          options
        )
    ],
    [
      'dropIndexes',
      () => mongoIndexOps['mongo.dropIndex'].run(adapter, { ...target, index: 'a_1' }, options)
    ],
    [
      'aggregate',
      () =>
        mongoPipelineOps['mongo.runPipeline'].run(
          adapter,
          {
            ...target,
            pipelineEjson: ejson(`[{ $match: { a: "${SECRET}" } }, { $out: "copy" }]`),
            isConfirmed: true
          },
          options
        )
    ],
    [
      'aggregate',
      () =>
        mongoPipelineOps['mongo.previewPipeline'].run(
          adapter,
          { ...target, pipelineEjson: ejson(`[{ $match: { a: "${SECRET}" } }]`) },
          options
        )
    ],
    [
      // What it is, is read before anything is written.
      'listCollections',
      () =>
        mongoWorkerOps['mongo.insertDocuments'].run(
          adapter,
          { ...target, documentEjsons: [ejson(`{ a: "${SECRET}" }`)], allOrNothing: false },
          options
        )
    ],
    ['listIndexes', () => mongoIndexOps['mongo.listIndexes'].run(adapter, target, options)],
    ['drop', () => mongoSchemaOps['mongo.dropCollection'].run(adapter, target, options)]
  ];

  it.each(refused)('repeats nothing of a refused %s', async (command, ask) => {
    const text = await said(ask());
    expect(text).toMatch(
      new RegExp(`Your user may not run ${command} on the database \\W*no_such_database`)
    );
    expect(text).not.toMatch(/lsid|clusterTime|signature|UUID/);
    expect(text).not.toContain(SECRET);
  });

  it('says little about a search index it may not create', async () => {
    const text = await said(
      mongoSearchOps['mongo.createSearchIndex'].run(
        adapter,
        {
          ...target,
          index: 'default',
          kind: 'search',
          definitionEjson: ejson(`{ mappings: { dynamic: true }, x: "${SECRET}" }`)
        },
        options
      )
    );
    expect(text).not.toMatch(/lsid|clusterTime|signature/);
    expect(text).not.toContain(SECRET);
  });
});

describe.skipIf(!isLabUp)('an error with a huge value', () => {
  const name = `b547_${process.pid}_huge`;
  let app: MongoClient;
  let adapter: MongoAdapter;

  beforeAll(async () => {
    const [[, port]] = TOPOLOGIES;
    [app, adapter] = await Promise.all([labClient(port), connectToLab(port)]);
    await app.db(LAB_DATABASE).collection(name).insertOne({ a: 1 });
  });
  afterAll(async () => {
    await app?.db(LAB_DATABASE).dropCollection(name);
    await Promise.all([adapter?.disconnect(), app?.close()]);
  });

  it('is short, with its reason first, in the query mode and in a preview', async () => {
    // Folded into the filter, the list is larger than a document may be. 9.0 runs it.
    const filter =
      '{ $expr: { $gte: [{ $reduce: { input: { $range: [0, 1500000] }, initialValue: 0, in: { $add: ["$$value", 1] } } }, 0] } }';
    const texts = [
      await said(adapter.query(`db.${name}.find(${filter})`, undefined, LAB_DATABASE)),
      await said(
        mongoPipelineOps['mongo.previewPipeline'].run(
          adapter,
          {
            database: LAB_DATABASE,
            collection: name,
            pipelineEjson: ejson(`[{ $match: ${filter} }]`)
          },
          options
        )
      )
    ];
    for (const text of texts) expect(text.length).toBeLessThan(2_000);
    if (process.env.MONGO_LAB_SERVERS) return;
    for (const text of texts) expect(text).toContain('Size must be between 0 and 16793600');
  });
});

describe.skipIf(!isLabUp)('a preview that takes too long', () => {
  const name = `b547_${process.pid}_slow`;
  let app: MongoClient;
  let adapter: MongoAdapter;

  beforeAll(async () => {
    const [[, port]] = TOPOLOGIES;
    [app, adapter] = await Promise.all([labClient(port), connectToLab(port)]);
    await app.db(LAB_DATABASE).collection(name).insertOne({ a: 0 });
  });
  afterAll(async () => {
    await app?.db(LAB_DATABASE).dropCollection(name);
    await Promise.all([adapter?.disconnect(), app?.close()]);
  });

  it('says so, and what makes it faster', async () => {
    const many = '{ $set: { r: { $range: ["$a", 100000] } } }, { $unwind: "$r" }';
    const preview = (pipeline: string) =>
      said(
        mongoPipelineOps['mongo.previewPipeline'].run(
          adapter,
          { database: LAB_DATABASE, collection: name, pipelineEjson: ejson(pipeline) },
          options
        )
      );
    const [text, filtered] = await Promise.all([
      preview(`[${many}, ${many}, { $match: { r: -1 } }]`),
      preview(`[{ $match: { a: { $exists: true } } }, ${many}, ${many}, { $match: { r: -1 } }]`)
    ]);
    expect(text).toMatch(/The preview was stopped after \d+ seconds\. A \$match or \$limit/);
    expect(filtered).toMatch(/stopped after \d+ seconds\. An index on the fields of the first/);
  }, 40_000);
});
