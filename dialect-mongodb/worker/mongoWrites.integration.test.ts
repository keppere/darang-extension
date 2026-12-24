import { randomUUID } from 'node:crypto';
import { BSON, type Collection, type Document, type MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import type {
  MongoDeleteTarget,
  MongoDocumentEdit,
  MongoWireFieldEdit,
  MongoWirePath,
  MongoWriteOutcome
} from '@ext/dialect-mongodb/shared/ops';
import type { MongoAdapter } from './MongoAdapter';
import { readBson } from './bsonReader';
import { applyEdits, deleteDocuments } from './mongoEdits';
import { insertDocuments } from './mongoInserts';
import {
  connectToLab,
  isLabUp,
  LAB_DATABASE as database,
  labClient,
  shardCollection,
  TOPOLOGIES
} from './testing/mongoLab';

const PREFIX = `m2b_write_${process.pid}`;
const MEGABYTE = 1024 * 1024;
const {
  Binary,
  BSONRegExp,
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

/** A plain value as the window would send it. */
const ejson = (value: unknown): string => {
  const bytes = BSON.serialize({ value });
  const [, wrapped] = readBson(bytes).entries[0];
  return writeEjson(wrapped);
};

const set = (path: MongoWirePath, value: unknown): MongoWireFieldEdit => ({
  kind: 'set',
  path,
  valueEjson: ejson(value)
});
const rename = (path: MongoWirePath, name: string): MongoWireFieldEdit => ({
  kind: 'rename',
  path,
  name
});

const EVERY_TYPE: Record<string, unknown> = {
  int: new Int32(5),
  long: Long.fromString('9223372036854775807'),
  double: new Double(1.5),
  nan: new Double(NaN),
  infinity: new Double(Infinity),
  negativeZero: new Double(-0),
  decimal: Decimal128.fromString('1.10'),
  text: '$price',
  bool: true,
  null: null,
  date: new Date(5),
  objectId: new ObjectId(),
  binary: new Binary(Buffer.from('hi'), 0),
  uuid: new Binary(Buffer.alloc(16, 7), 4),
  regex: new BSONRegExp('^a', 'i'),
  timestamp: new Timestamp({ t: 5, i: 1 }),
  code: new Code('x'),
  scoped: new Code('x', { a: 1 }),
  symbol: new BSON.BSONSymbol('s'),
  minKey: new MinKey(),
  maxKey: new MaxKey(),
  array: [new Int32(1), { a: new Int32(1) }],
  object: { b: new Int32(1), a: 'x' }
};

/** The loaded document, the edits, what someone else does meanwhile, the outcome, and the document after it. */
type EditCase = [
  name: string,
  document: Document,
  edits: MongoWireFieldEdit[],
  meanwhile: Document | undefined,
  outcome: MongoWriteOutcome['kind'],
  after?: Document
];

const EDIT_CASES: EditCase[] = [
  [
    'keeps another field changed meanwhile',
    { a: 1, b: 1 },
    [set(['a'], 2)],
    { $set: { b: 9 } },
    'done',
    { a: 2, b: 9 }
  ],
  ['same field changed', { a: 1 }, [set(['a'], 2)], { $set: { a: 7 } }, 'conflict', { a: 7 }],
  [
    'only its type changed',
    { a: new Int32(1) },
    [set(['a'], 2)],
    { $set: { a: new Double(1) } },
    'conflict'
  ],
  ['only its case changed', { a: 'x' }, [set(['a'], 'y')], { $set: { a: 'X' } }, 'conflict'],
  ['field removed', { a: 1 }, [set(['a'], 2)], { $unset: { a: '' } }, 'conflict'],
  ['null became missing', { a: null }, [set(['a'], 2)], { $unset: { a: '' } }, 'conflict'],
  ['value became an array with it', { a: 1 }, [set(['a'], 2)], { $set: { a: [1] } }, 'conflict'],
  ['added meanwhile', { a: 1 }, [set(['n'], 2)], { $set: { n: 5 } }, 'conflict'],
  ['adds a field', { a: 1 }, [set(['n'], 2)], undefined, 'done', { a: 1, n: 2 }],
  ['added as null meanwhile', { a: 1 }, [set(['n'], 2)], { $set: { n: null } }, 'conflict'],
  [
    'parent became an array',
    { p: { a: 1 } },
    [set(['p', 'a'], 2)],
    { $set: { p: [{ a: 1 }] } },
    'conflict'
  ],
  [
    'an array item',
    { l: [1, { x: 1 }] },
    [set(['l', 1, 'x'], 2)],
    undefined,
    'done',
    { l: [1, { x: 2 }] }
  ],
  ['array grew meanwhile', { l: [1, 2] }, [set(['l', 0], 9)], { $push: { l: 3 } }, 'conflict'],
  [
    'removes a field',
    { a: 1, b: 2 },
    [{ kind: 'unset', path: ['a'] }],
    undefined,
    'done',
    { b: 2 }
  ],
  ['renames', { a: 1, b: 2 }, [rename(['a'], 'z')], undefined, 'done', { b: 2, z: 1 }],
  [
    'rename onto a new field',
    { a: 1 },
    [rename(['a'], 'z')],
    { $set: { z: 5 } },
    'conflict',
    { a: 1, z: 5 }
  ],
  [
    'renames, then changes',
    { a: 1 },
    [rename(['a'], 'z'), set(['z'], 3)],
    undefined,
    'done',
    { z: 3 }
  ],
  [
    'swaps names',
    { a: 1, b: 2 },
    [rename(['a'], 't'), rename(['b'], 'a'), rename(['t'], 'b')],
    undefined,
    'done',
    { a: 2, b: 1 }
  ],
  [
    'renames a child, then its parent',
    { p: { a: 1 } },
    [rename(['p', 'a'], 'b'), rename(['p'], 'q')],
    undefined,
    'done',
    { q: { b: 1 } }
  ],
  [
    'a name that is a number',
    { p: { 0: 'x' } },
    [set(['p', '0'], 'y')],
    undefined,
    'done',
    { p: { 0: 'y' } }
  ],
  [
    'such a parent became an array',
    { p: { 0: 'x' } },
    [set(['p', '0'], 'y')],
    { $set: { p: ['x'] } },
    'conflict'
  ],
  [
    'text that looks like a field',
    { a: '$b', b: '$$ROOT' },
    [set(['a'], '$c'), set(['b'], 'z')],
    undefined,
    'done',
    { a: '$c', b: 'z' }
  ],
  ['the same value again', { a: 1 }, [set(['a'], 1)], undefined, 'unchanged', { a: 1 }]
];

describe.skipIf(!isLabUp).each(TOPOLOGIES)('writing to a %s', (name, port) => {
  const hasTransactions = name !== 'standalone';
  let adapter: MongoAdapter;
  let client: MongoClient;
  let shared: ReturnType<typeof newCollection>;
  const made: string[] = [];

  function newCollection() {
    const collection = `${PREFIX}_${randomUUID().slice(0, 8)}`;
    made.push(collection);
    return { collection, native: client.db(database).collection(collection) };
  }

  /** The document as the window has it after a page. */
  async function load(native: Collection, _id: unknown): Promise<string> {
    const [bytes] = await native.find({ _id } as Document, { raw: true }).toArray();
    return writeEjson(readBson(bytes as unknown as Uint8Array));
  }

  const edit = async (collection: string, edits: MongoDocumentEdit[], allOrNothing = false) =>
    (await applyEdits(adapter, { database, collection, edits, allOrNothing })).outcomes;
  const remove = async (collection: string, targets: MongoDeleteTarget[], allOrNothing = false) =>
    (await deleteDocuments(adapter, { database, collection, targets, allOrNothing })).outcomes;
  const insert = async (collection: string, documentEjsons: string[], allOrNothing = false) =>
    (await insertDocuments(adapter, { database, collection, documentEjsons, allOrNothing }))
      .outcomes;
  const fields = (loadedEjson: string, ...edits: MongoWireFieldEdit[]): MongoDocumentEdit => ({
    loadedEjson,
    change: { kind: 'fields', edits }
  });
  const replacement = (loadedEjson: string, documentEjson: string): MongoDocumentEdit => ({
    loadedEjson,
    change: { kind: 'replace', documentEjson }
  });
  const kinds = (outcomes: readonly MongoWriteOutcome[]) => outcomes.map(({ kind }) => kind);

  beforeAll(async () => {
    [adapter, client] = await Promise.all([connectToLab(port), labClient(port)]);
    shared = newCollection();
    await client.db(database).createCollection(shared.collection);
  });

  afterAll(async () => {
    await Promise.all(made.map(collection => client.db(database).dropCollection(collection)));
    await Promise.all([adapter?.disconnect(), client?.close()]);
  });

  it.each(Object.entries(EVERY_TYPE))('checks and writes a value of type %s', async (type, v) => {
    const { collection, native } = shared;
    const _id = `type ${type}`;
    const original = { _id, v, keep: '$keep', nest: { v } } as Document;
    await native.insertOne(original);
    const loaded = await load(native, _id);
    for (const path of [['v'], ['nest', 'v']]) {
      const change = fields(loaded, set(path, 'new'));
      expect(kinds(await edit(collection, [change]))).toEqual(['done']);
      expect(kinds(await edit(collection, [change]))).toEqual(['conflict']);
      const [back] = await edit(collection, [fields(await load(native, _id), set(path, v))]);
      expect(back).toEqual({ kind: 'done', documentEjson: loaded });
    }
    const other = await load(native, _id);
    await native.updateOne({ _id } as Document, { $set: { keep: 'changed' } });
    const stale = replacement(other, ejson({ _id, r: 1 }));
    expect(await edit(collection, [stale])).toEqual([
      { kind: 'conflict', documentEjson: await load(native, _id) }
    ]);
    expect(kinds(await remove(collection, [{ kind: 'document', documentEjson: other }]))).toEqual([
      'conflict'
    ]);
    const fresh: MongoDeleteTarget = {
      kind: 'document',
      documentEjson: await load(native, _id)
    };
    expect(await remove(collection, [fresh])).toEqual([{ kind: 'done' }]);
    expect(await remove(collection, [fresh])).toEqual([{ kind: 'gone' }]);
  });

  it.each(EDIT_CASES)('%s', async (_id, document, edits, meanwhile, outcome, after) => {
    const { collection, native } = shared;
    await native.insertOne({ _id, ...document } as Document);
    const loaded = await load(native, _id);
    if (meanwhile) await native.updateOne({ _id } as Document, meanwhile);
    const [result] = await edit(collection, [fields(loaded, ...edits)]);
    expect(result.kind).toBe(outcome);
    if (result.kind === 'done' || result.kind === 'conflict') {
      expect(result.documentEjson).toBe(await load(native, _id));
    }
    if (after) {
      expect(await native.findOne({ _id } as Document, { projection: { _id: 0 } })).toEqual(after);
    }
  });

  it('finds documents whose _id is null, an object or a date', async () => {
    const { collection, native } = shared;
    for (const _id of [null, { b: 1, a: 'x' }, new Date(3)]) {
      expect(kinds(await insert(collection, [ejson({ _id, a: 1 })]))).toEqual(['done']);
      const loaded = await load(native, _id);
      expect(loaded).toBe(ejson({ _id, a: 1 }));
      expect(kinds(await edit(collection, [fields(loaded, set(['a'], 2))]))).toEqual(['done']);
      expect(await native.deleteOne({ _id } as Document)).toMatchObject({ deletedCount: 1 });
    }
  });

  it('sees a change of nothing but the order of fields', async () => {
    const { collection, native } = shared;
    await native.insertOne({ _id: 'order', a: 1, b: 2 } as Document);
    const documentEjson = await load(native, 'order');
    await native.replaceOne({ _id: 'order' } as Document, { b: 2, a: 1 });
    expect(kinds(await remove(collection, [{ kind: 'document', documentEjson }]))).toEqual([
      'conflict'
    ]);
  });

  it('is not fooled by a collection that ignores case', async () => {
    const { collection } = newCollection();
    const native = await client
      .db(database)
      .createCollection(collection, { collation: { locale: 'en', strength: 2 } });
    await native.insertOne({ _id: 'x', a: 'v' } as Document);
    const loaded = await load(native, 'x');
    await native.updateOne({ _id: 'x' } as Document, { $set: { a: 'V' } });
    expect(kinds(await edit(collection, [fields(loaded, set(['a'], 'w'))]))).toEqual(['conflict']);
    await native.deleteMany({});
    await native.insertOne({ _id: 'X', a: 'v' } as Document);
    expect(await remove(collection, [{ kind: 'uncompared', keyEjson: '{"_id":"x"}' }])).toEqual([
      { kind: 'gone' }
    ]);
    expect(await native.countDocuments()).toBe(1);
  });

  it('edits up to 4 MB and deletes a larger document only by its key', async () => {
    const { collection, native } = shared;
    await native.insertOne({ _id: 'big', text: 'y'.repeat(3.9 * MEGABYTE) } as Document);
    const larger = ejson({ _id: 'big', text: 'z'.repeat(7.5 * MEGABYTE) });
    const loaded = await load(native, 'big');
    expect(kinds(await edit(collection, [replacement(loaded, larger)]))).toEqual(['done']);
    const tooLarge = await load(native, 'big');
    expect(kinds(await edit(collection, [replacement(tooLarge, '{"_id":"big"}')]))).toEqual([
      'refused'
    ]);
    const compared: MongoDeleteTarget = { kind: 'document', documentEjson: tooLarge };
    expect(kinds(await remove(collection, [compared]))).toEqual(['needsConfirmation']);
    expect(await native.countDocuments({ _id: 'big' } as Document)).toBe(1);
    const byKey: MongoDeleteTarget = { kind: 'uncompared', keyEjson: '{"_id":"big"}' };
    expect(await remove(collection, [byKey])).toEqual([{ kind: 'done' }]);
  }, 30_000);

  it('saves several one by one, whatever becomes of the others', async () => {
    const { collection, native } = newCollection();
    await native.createIndex({ u: 1 }, { unique: true });
    await native.insertMany([1, 2, 3, 4].map(n => ({ _id: n, u: n }) as Document));
    const loaded = await Promise.all([1, 2, 3, 4].map(n => load(native, n)));
    await native.deleteOne({ _id: 2 } as Document);
    const outcomes = await edit(collection, [
      fields(loaded[0], set(['u'], 4)),
      fields(loaded[1], set(['u'], 20)),
      fields('{"no":"id"}', set(['u'], 1)),
      fields('not EJSON', set(['u'], 1)),
      fields(loaded[2], set(['u'], 30)),
      replacement(loaded[3], '{"_id":{"$numberInt":"4"},"x":{"$undefined":true}}')
    ]);
    expect(kinds(outcomes)).toEqual(['failed', 'gone', 'refused', 'refused', 'done', 'refused']);
    expect(await native.distinct('u')).toEqual([1, 4, 30]);
  });

  it.runIf(hasTransactions)('saves all or nothing', async () => {
    const { collection, native } = newCollection();
    await native.insertMany([1, 2, 3].map(n => ({ _id: n, a: n }) as Document));
    const loaded = await Promise.all([1, 2, 3].map(n => load(native, n)));
    const change = (n: number, to: number) => fields(loaded[n - 1], set(['a'], to));
    const values = async () => (await native.find().sort({ _id: 1 }).toArray()).map(d => d.a);

    await native.updateOne({ _id: 2 } as Document, { $set: { a: 99 } });
    const edits = [change(1, 10), change(1, 1), change(2, 20), change(3, 30)];
    const conflict = await edit(collection, edits, true);
    expect(kinds(conflict)).toEqual(['notSaved', 'unchanged', 'conflict', 'notSaved']);
    expect(await values()).toEqual([1, 99, 3]);

    const refused = await edit(collection, [change(1, 10), fields('{}', set(['a'], 1))], true);
    expect(kinds(refused)).toEqual(['notSaved', 'refused']);

    await native.updateOne({ _id: 2 } as Document, { $set: { a: 2 } });
    const saved = await edit(collection, edits, true);
    expect(kinds(saved)).toEqual(['done', 'unchanged', 'done', 'done']);
    expect(await values()).toEqual([10, 20, 30]);

    const targets = await Promise.all(
      [1, 2].map(async (n): Promise<MongoDeleteTarget> => ({
        kind: 'document',
        documentEjson: await load(native, n)
      }))
    );
    const stale: MongoDeleteTarget = { kind: 'document', documentEjson: loaded[2] };
    expect(kinds(await remove(collection, [...targets, stale], true))).toEqual([
      'notSaved',
      'notSaved',
      'conflict'
    ]);
    expect(kinds(await remove(collection, targets, true))).toEqual(['done', 'done']);
    expect(await values()).toEqual([30]);
  });

  it.runIf(hasTransactions)('reports a document another transaction is changing', async () => {
    const { collection, native } = newCollection();
    await native.insertOne({ _id: 1, a: 1 } as Document);
    const loaded = await load(native, 1);
    const session = client.startSession();
    try {
      session.startTransaction();
      await native.updateOne({ _id: 1 } as Document, { $set: { a: 5 } }, { session });
      const [outcome] = await edit(collection, [fields(loaded, set(['a'], 2))], true);
      expect(outcome.kind).toBe('failed');
      await session.commitTransaction();
      const [after] = await edit(collection, [fields(loaded, set(['a'], 2))], true);
      expect(after.kind).toBe('conflict');
    } finally {
      await session.endSession();
    }
  });

  it.runIf(!hasTransactions)('refuses all or nothing without transactions', async () => {
    const { collection, native } = shared;
    const documents = ['{"_id":"together"}'];
    const targets: MongoDeleteTarget[] = [{ kind: 'uncompared', keyEjson: documents[0] }];
    expect(kinds(await insert(collection, documents, true))).toEqual(['refused']);
    expect(kinds(await remove(collection, targets, true))).toEqual(['refused']);
    expect(await native.countDocuments({ _id: 'together' } as Document)).toBe(0);
  });

  it('inserts documents, with an outcome for each', async () => {
    const { collection, native } = newCollection();
    const typed = ejson({ a: 1, _id: 'typed', ...EVERY_TYPE });
    const outcomes = await insert(collection, [
      typed,
      '{"_id":"typed"}',
      '{"$darangObject":[["$oid","text"],["2","b"],["1","a"],["__proto__",null]]}',
      '{"x":{"$undefined":true}}',
      `{"_id":"huge","text":"${'x'.repeat(16 * MEGABYTE)}"}`,
      '[]',
      '{"_id":"clock","at":{"$timestamp":{"t":0,"i":0}}}',
      '{"_id":[]}'
    ]);
    expect(kinds(outcomes)).toEqual([
      'done',
      'failed',
      'done',
      'refused',
      'refused',
      'refused',
      'done',
      'failed'
    ]);
    const documentOf = (index: number) => {
      const outcome = outcomes[index];
      return outcome.kind === 'done' ? (outcome.documentEjson ?? '') : '';
    };
    expect(documentOf(0)).toBe(await load(native, 'typed'));
    expect(documentOf(2)).toMatch(
      /^\{"\$darangObject":\[\["_id",\{"\$oid":"\w{24}"\}\],\["\$oid","text"\],\["2","b"\],\["1","a"\],\["__proto__",null\]\]\}$/
    );
    expect(documentOf(6)).toBe(await load(native, 'clock'));
    expect(documentOf(6)).not.toContain('"t":0');
    expect(await native.countDocuments()).toBe(3);
  }, 30_000);

  it.runIf(hasTransactions)('inserts all or nothing', async () => {
    const { collection, native } = newCollection();
    const documents = ['{"_id":"a"}', '{"_id":"b"}', '{"_id":"a"}', '{"_id":"c"}'];
    expect(kinds(await insert(collection, documents, true))).toEqual([
      'notSaved',
      'notSaved',
      'failed',
      'notSaved'
    ]);
    expect(kinds(await insert(collection, ['{"_id":"a"}', '[]'], true))).toEqual([
      'notSaved',
      'refused'
    ]);
    expect(await native.countDocuments()).toBe(0);
    expect(kinds(await insert(collection, documents.slice(0, 2), true))).toEqual(['done', 'done']);
    expect(await native.countDocuments()).toBe(2);
  });

  it('calls nothing saved when the server refuses the whole insert', async () => {
    const outcomes = await insert('x'.repeat(300), ['{"_id":"a"}', '{"_id":"b"}']);
    expect(kinds(outcomes)).toEqual(['failed', 'failed']);
  });

  it('tells a refused document from one that is only not confirmed', async () => {
    const { collection, native } = newCollection();
    await native.insertOne({ _id: 'taken' } as Document);
    const strict = await connectToLab(port, { mongoOptions: { uriOptions: 'w=7&wtimeoutMS=500' } });
    try {
      const documentEjsons = ['{"_id":"a"}', '{"_id":"taken"}', '{"_id":"b"}'];
      const request = { database, collection, documentEjsons, allOrNothing: false };
      const { outcomes } = await insertDocuments(strict, request);
      // A standalone server refuses such a write as a whole.
      expect(kinds(outcomes)).toEqual(
        name === 'standalone' ? ['failed', 'failed', 'failed'] : ['unknown', 'failed', 'unknown']
      );
      expect(await native.countDocuments()).toBe(name === 'standalone' ? 1 : 3);
    } finally {
      await strict.disconnect();
    }
  });

  it('refuses a name with a null character, and only that edit', async () => {
    const { collection, native } = newCollection();
    await native.insertMany([1, 2, 3].map(n => ({ _id: n, a: n }) as Document));
    const [first, second, third] = await Promise.all([1, 2, 3].map(n => load(native, n)));
    const outcomes = await edit(collection, [
      fields(first, set(['a'], 10)),
      fields(second, { kind: 'set', path: ['a'], valueEjson: '{"x\\u0000y":true}' }),
      replacement(
        third,
        '{"_id":{"$numberInt":"3"},"r":{"$regularExpression":{"pattern":"a\\u0000","options":""}}}'
      )
    ]);
    expect(kinds(outcomes)).toEqual(['done', 'refused', 'refused']);
    expect(kinds(await insert(collection, ['{"_id":4,"b":[{"x\\u0000":true}]}']))).toEqual([
      'refused'
    ]);
  });

  it('says what a stopped save has done and what not', async () => {
    const { collection, native } = newCollection();
    const ids = Array.from({ length: 300 }, (_, n) => n);
    await native.insertMany(ids.map(n => ({ _id: n, a: 'old' }) as Document));
    const edits = ids.map(n => fields(ejson({ _id: n, a: 'old' }), set(['a'], 'new')));
    const abort = new AbortController();
    const request = { database, collection, edits, allOrNothing: false };
    const saving = applyEdits(adapter, request, abort.signal);
    // A stop before the first write would end the save without outcomes.
    await vi.waitFor(async () => expect(await native.findOne({ a: 'new' })).not.toBeNull(), {
      interval: 2,
      timeout: 10_000
    });
    abort.abort();
    const { outcomes } = await saving;
    const count = (kind: MongoWriteOutcome['kind']) =>
      kinds(outcomes).filter(k => k === kind).length;
    expect(outcomes).toHaveLength(300);
    expect(count('notSaved')).toBeGreaterThan(0);
    expect(count('done') + count('unknown') + count('notSaved')).toBe(300);
    const saved = await native.countDocuments({ a: 'new' });
    expect(saved).toBeGreaterThanOrEqual(count('done'));
    expect(saved).toBeLessThanOrEqual(count('done') + count('unknown'));
  });

  it('refuses edits of a view and of a capped collection, which takes new documents', async () => {
    const { native, collection } = newCollection();
    await native.insertOne({ _id: 1 } as Document);
    const view = `${collection}_view`;
    const capped = `${collection}_capped`;
    await client.db(database).createCollection(view, { viewOn: collection, pipeline: [] });
    await client.db(database).createCollection(capped, { capped: true, size: 10_000 });
    try {
      const change = fields('{"_id":{"$numberInt":"1"}}', set(['a'], 1));
      expect(kinds(await edit(view, [change, change]))).toEqual(['refused', 'refused']);
      expect(kinds(await insert(view, ['{}']))).toEqual(['refused']);
      expect(kinds(await edit(capped, [change]))).toEqual(['refused']);
      expect(kinds(await insert(capped, ['{}']))).toEqual(['done']);
    } finally {
      await client.db(database).dropCollection(view);
      await client.db(database).dropCollection(capped);
    }
  });

  it('saves although the connection asks for no answers (w=0)', async () => {
    const { collection, native } = shared;
    const silent = await connectToLab(port, { mongoOptions: { uriOptions: 'w=0' } });
    try {
      const request = { database, collection, allOrNothing: hasTransactions };
      const documentEjsons = ['{"_id":"w0","a":"b"}'];
      const { outcomes } = await insertDocuments(silent, { ...request, documentEjsons });
      expect(kinds(outcomes)).toEqual(['done']);
      const edits = [fields(await load(native, 'w0'), set(['a'], 'c'))];
      expect(await applyEdits(silent, { ...request, edits })).toEqual({
        outcomes: [{ kind: 'done', documentEjson: '{"_id":"w0","a":"c"}' }]
      });
    } finally {
      await silent.disconnect();
    }
  });

  it.runIf(name === 'sharded cluster')('edits by a shard key other than _id', async () => {
    const { collection, native } = newCollection();
    const root = await labClient(port, 'root');
    await shardCollection(root, collection, { region: 1, 'x.y': 1 });
    await root.close();
    await native.insertMany([
      { _id: 1, region: 'eu', x: { y: 1 }, a: 1 },
      { _id: 2, a: 1 }
    ] as Document[]);
    for (const id of [1, 2]) {
      const loaded = await load(native, id);
      expect(kinds(await edit(collection, [fields(loaded, set(['a'], 2))]))).toEqual(['done']);
      const fresh = await load(native, id);
      expect(kinds(await edit(collection, [fields(fresh, set(['region'], 'us'))]))).toEqual([
        'refused'
      ]);
      const key =
        id === 1 ? { _id: id, region: 'eu', x: { y: 1 } } : { _id: id, region: null, x: null };
      const incomplete: MongoDeleteTarget = {
        kind: 'uncompared',
        keyEjson: ejson({ _id: new Int32(id) })
      };
      expect(kinds(await remove(collection, [incomplete]))).toEqual(['refused']);
      const wrong: MongoDeleteTarget = {
        kind: 'uncompared',
        keyEjson: ejson({ ...key, region: 'us' })
      };
      const right: MongoDeleteTarget = { kind: 'uncompared', keyEjson: ejson(key) };
      expect(kinds(await remove(collection, [wrong, right], true))).toEqual(['gone', 'notSaved']);
      expect(kinds(await remove(collection, [wrong, right]))).toEqual(['gone', 'done']);
    }
  });
});
