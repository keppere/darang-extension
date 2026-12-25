import {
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
  Timestamp,
  type Document,
  type MongoClient
} from 'mongodb';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { draftValidator } from '@ext/dialect-mongodb/shared/jsonSchemaDraft';
import { readEjsonObject, writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import { shellText } from '@ext/dialect-mongodb/shared/mongoShellText';
import {
  NO_RULES,
  type MongoValidationRules,
  type ValidatorTestBudget
} from '@ext/dialect-mongodb/shared/validationOps';
import type { MongoAdapter } from './MongoAdapter';
import { createValidationOps, mongoValidationOps } from './ops.validation';
import { analyseSchema } from './schemaAnalysis';
import {
  connectToLab,
  insertNumbered,
  isFullLab,
  isLabUp,
  LAB_DATABASE,
  labClient,
  shardCollection,
  TOPOLOGIES
} from './testing/mongoLab';
import { parseTestValue } from './testing/values';

// Changing collections on a sharded 7.0 takes seconds when other tests run beside it.
vi.setConfig({ testTimeout: 30_000 });

const PREFIX = `m10a_${process.pid}`;
const nameOf = (what: string) => `${PREFIX}_${what}`;
const target = (what: string) => ({ database: LAB_DATABASE, collection: nameOf(what) });
const never = new AbortController().signal;
const ejson = (text: string) => writeEjson(parseTestValue(text));

const read = (adapter: MongoAdapter, what: string) =>
  mongoValidationOps['mongo.readValidator'].run(adapter, target(what), { signal: never });

const test = (adapter: MongoAdapter, what: string, validatorEjson: string, signal = never) =>
  mongoValidationOps['mongo.testValidator'].run(
    adapter,
    { ...target(what), validatorEjson },
    { signal }
  );

const testWithin = (
  adapter: MongoAdapter,
  what: string,
  rules: string,
  budget: ValidatorTestBudget
) =>
  createValidationOps(budget)['mongo.testValidator'].run(
    adapter,
    { ...target(what), validatorEjson: ejson(rules) },
    { signal: never }
  );

const save = (
  adapter: MongoAdapter,
  what: string,
  loaded: MongoValidationRules,
  rules: MongoValidationRules
) =>
  mongoValidationOps['mongo.setValidator'].run(
    adapter,
    { ...target(what), loaded, rules },
    { signal: never }
  );

/** Every kind of value the driver can write, nested, missing and mixed. */
const VARIED: Document[] = [
  {
    text: 'a',
    int: new Int32(1),
    mixed: new Int32(1),
    nested: { always: true, sometimes: new Date(0), deep: { er: [new Int32(1)] } },
    list: [{ sku: 'x', n: new Int32(1) }, { sku: 'y' }],
    byDay: { '2026-01-01': new Int32(1), '2026-01-02': 'closed' },
    byDayAndName: { '2026-01-01': new Int32(1), total: new Int32(2) }
  },
  {
    text: 'b',
    int: new Int32(2),
    mixed: 'two',
    nested: { always: false, deep: { er: [] } },
    list: [],
    byDay: {},
    byDayAndName: { rare: 'x' },
    long: Long.fromString('9223372036854775807'),
    double: new Double(1.5),
    decimal: Decimal128.fromString('1.50'),
    id: new ObjectId(),
    binary: new Binary(Buffer.from('hi'), 0),
    regex: new BSONRegExp('^a', 'i'),
    timestamp: new Timestamp({ t: 1, i: 1 }),
    code: new Code('x'),
    scoped: new Code('x', { a: 1 }),
    min: new MinKey(),
    max: new MaxKey(),
    'a.b': new Int32(1),
    mapReduce: new Int32(1),
    '': new Int32(1)
  },
  {
    text: null,
    int: new Int32(3),
    mixed: null,
    nested: { always: true, deep: {} },
    list: 'none',
    byDay: { '2026-01-03': null },
    byDayAndName: {},
    grid: [[new Int32(1)], ['x']]
  },
  { text: 'a', int: new Int32(4), mixed: [new Int32(1)], nested: { always: true, deep: 5 } },
  { text: 'b', int: new Int32(5), mixed: { a: new Int32(1) }, nested: { always: true } }
].map(document => ({ ...document, 'dot.ted': new Int32(1), $dollar: new Int32(1) }));

describe.skipIf(!isLabUp).each(TOPOLOGIES)('validation ops on a %s', (topology, port) => {
  let app: MongoClient;
  let root: MongoClient;
  let adapter: MongoAdapter;
  /** `app` may read and write documents, but not change rules. */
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
    await insertNumbered(db.collection(nameOf('large')), 3_000);
    await db.collection(nameOf('varied')).insertMany(VARIED);
  }, 60_000);

  afterAll(async () => {
    const db = root?.db(LAB_DATABASE);
    const collections = await db?.listCollections({ name: { $regex: `^${PREFIX}` } }).toArray();
    for (const { name } of collections ?? []) await db.dropCollection(name);
    await Promise.all([adapter?.disconnect(), admin?.disconnect(), app?.close(), root?.close()]);
  });

  // ── Reading and saving ──

  it('saves, changes and removes rules', async () => {
    const collection = await app.db(LAB_DATABASE).createCollection(nameOf('saved'));
    const { hasErrorAndLog, ...untouched } = await read(adapter, 'saved');
    expect(untouched).toEqual({ rules: NO_RULES });

    const rules: MongoValidationRules = {
      validatorEjson: ejson('{ $jsonSchema: { required: ["n"] }, "10": { $ne: 1 }, "9": 1 }'),
      level: 'moderate',
      action: 'warn'
    };
    expect(await save(admin, 'saved', NO_RULES, rules)).toEqual({ kind: 'saved', rules });
    expect((await read(adapter, 'saved')).rules).toEqual(rules);

    const strict = { ...rules, level: 'strict', action: 'error' } as const;
    expect(await save(admin, 'saved', rules, strict)).toEqual({ kind: 'saved', rules: strict });
    await expect(collection.insertOne({ m: 1 })).rejects.toMatchObject({ code: 121 });

    const logged = { ...strict, action: 'errorAndLog' } as const;
    const saving = save(admin, 'saved', strict, logged);
    if (hasErrorAndLog) expect(await saving).toEqual({ kind: 'saved', rules: logged });
    else await expect(saving).rejects.toThrow();

    expect(await save(admin, 'saved', hasErrorAndLog ? logged : strict, NO_RULES)).toEqual({
      kind: 'saved',
      rules: NO_RULES
    });
    await collection.insertOne({ m: 1 });
  });

  it('never overwrites rules that someone else changed', async () => {
    const db = app.db(LAB_DATABASE);
    await db.createCollection(nameOf('raced'));
    const { rules: loaded } = await read(adapter, 'raced');
    await root.db(LAB_DATABASE).command({
      collMod: nameOf('raced'),
      validator: { theirs: { $exists: true } },
      validationLevel: 'moderate'
    });
    const mine: MongoValidationRules = { ...NO_RULES, validatorEjson: ejson('{ mine: 1 }') };
    const theirs = {
      validatorEjson: ejson('{ theirs: { $exists: true } }'),
      level: 'moderate',
      action: 'error'
    };
    expect(await save(admin, 'raced', loaded, mine)).toEqual({
      kind: 'conflict',
      current: theirs
    });
    expect((await read(adapter, 'raced')).rules).toEqual(theirs);
    // Removing the rules is no way around it either.
    const { rules } = await read(adapter, 'raced');
    expect(await save(admin, 'raced', mine, NO_RULES)).toMatchObject({ kind: 'conflict' });
    // The rules are already what was asked for, as after a save whose answer was lost.
    expect(await save(admin, 'raced', loaded, rules)).toEqual({ kind: 'saved', rules });
  });

  it('changes the level of rules that could not be written here, and keeps them', async () => {
    const validator = { $jsonSchema: { properties: { mapReduce: { bsonType: 'int' } } } };
    await app.db(LAB_DATABASE).createCollection(nameOf('foreign'), { validator });
    const { rules } = await read(adapter, 'foreign');
    const off = { ...rules, level: 'off' } as const;
    expect(await save(admin, 'foreign', rules, off)).toEqual({ kind: 'saved', rules: off });
    const other = { ...rules, validatorEjson: ejson('{ $expr: { $function: {} } }') };
    await expect(save(admin, 'foreign', off, other)).rejects.toMatchObject({
      code: 'MONGO_UNSUPPORTED'
    });
  });

  it('says what a user lacks who may not change rules', async () => {
    const rules = { ...NO_RULES, validatorEjson: ejson('{ a: 1 }') };
    const req = { ...target('large'), loaded: NO_RULES, rules };
    await expect(
      mongoValidationOps['mongo.setValidator'].run(adapter, req, { signal: never })
    ).rejects.toThrow(/dbAdmin/);
  });

  it('refuses what can have no rules, and a read-only connection', async () => {
    const db = app.db(LAB_DATABASE);
    await db.createCollection(nameOf('view'), { viewOn: nameOf('large'), pipeline: [] });
    await db.createCollection(nameOf('series'), { timeseries: { timeField: 'at' } });
    const rules = { ...NO_RULES, validatorEjson: ejson('{ a: 1 }') };
    for (const [what, reason] of [
      ['view', /view/],
      ['series', /time series/]
    ] as const) {
      expect((await read(adapter, what)).unsupported).toMatch(reason);
      await expect(save(admin, what, NO_RULES, rules)).rejects.toThrow(reason);
      await expect(test(adapter, what, ejson('{ a: 1 }'))).rejects.toThrow(reason);
    }
    await expect(read(adapter, 'absent')).rejects.toThrow(/no collection/);

    const readOnly = await connectToLab(port, { mongoOptions: { readOnly: true } });
    try {
      expect((await read(readOnly, 'large')).saveRefusal).toBe('This connection is read-only.');
      await expect((async () => save(readOnly, 'large', NO_RULES, rules))()).rejects.toMatchObject({
        code: 'MONGO_READ_ONLY'
      });
      expect((await test(readOnly, 'large', ejson('{ n: { $gte: 0 } }'))).failing).toBe(0);
    } finally {
      await readOnly.disconnect();
    }
  });

  // ── Checking a draft ──

  it('counts the documents that break a draft, over several chunks', async () => {
    const result = await test(adapter, 'large', ejson('{ n: { $lt: 2900 } }'));
    expect(result).toMatchObject({ checked: 3_000, failing: 100, total: 3_000 });
    expect(result.endedBy).toBeUndefined();
    expect(result.first).toHaveLength(20);
    expect(result.first[0].failed).toEqual([{ path: 'n', rule: 'must match { $lt: 2900 }' }]);
    expect(await test(adapter, 'large', '{}')).toMatchObject({ failing: 0, first: [] });
  });

  it('says when a limit ended it', async () => {
    const budget = { documents: 1_500, maxTimeMs: 30_000, firstChunk: 1_000 };
    expect(await testWithin(adapter, 'large', '{ n: -1 }', budget)).toMatchObject({
      checked: 1_500,
      failing: 1_500,
      total: 3_000,
      endedBy: 'count'
    });
    const slow = `{ $expr: { $lt: [{ $reduce: {
      input: { $range: [0, 20000] }, initialValue: 0, in: { $add: ["$$value", 1] }
    } }, 0] } }`;
    const partial = await testWithin(adapter, 'large', slow, {
      documents: 1_000_000,
      maxTimeMs: 1_500,
      firstChunk: 10
    });
    expect(partial.endedBy).toBe('time');
    expect(partial.checked).toBeGreaterThan(0);
    expect(partial.checked).toBeLessThan(3_000);
    expect(partial.failing).toBe(partial.checked);
  });

  it('goes on after any type of _id', async () => {
    const ids = [new MinKey(), null, new Int32(1), new Double(1.5), 'a', { b: 1, 2: 3 }];
    const more = [new Binary(Buffer.from('x')), new ObjectId(), true, new Date(0), new MaxKey()];
    const documents = [...ids, ...more].map(_id => ({ _id }) as Document);
    await app.db(LAB_DATABASE).collection(nameOf('ids')).insertMany(documents);
    const budget = { documents: 1_000, maxTimeMs: 30_000, firstChunk: 1 };
    const result = await testWithin(adapter, 'ids', '{ n: 1 }', budget);
    expect(result).toMatchObject({ checked: 11, failing: 11 });
    expect(new Set(result.first.map(({ idEjson }) => idEjson)).size).toBe(11);
  });

  it.skipIf(isSharded)('reads each chunk from where the last one ended', async () => {
    const collection = app.db(LAB_DATABASE).collection(nameOf('large'));
    const [{ _id: middle }] = await collection.find().sort({ _id: 1 }).skip(2_000).toArray();
    const { executionStats } = await collection
      .find({ $expr: { $gt: ['$_id', { $literal: middle }] } })
      .sort({ _id: 1 })
      .explain('executionStats');
    expect(executionStats).toMatchObject({ nReturned: 999, totalKeysExamined: 999 });
  });

  it('can be stopped, and the connection works on', async () => {
    const stop = new AbortController();
    const slow = `{ $expr: { $lt: [{ $reduce: {
      input: { $range: [0, 200000] }, initialValue: 0, in: { $add: ["$$value", 1] }
    } }, 0] } }`;
    const running = test(adapter, 'large', ejson(slow), stop.signal);
    setTimeout(() => stop.abort(), 200);
    await expect(running).rejects.toMatchObject({ code: 'MONGO_STOPPED' });
    expect((await test(adapter, 'large', '{}')).checked).toBe(3_000);
  });

  it('reports rules the server does not take, and never sends JavaScript', async () => {
    await expect(test(adapter, 'large', ejson('{ $jsonSchema: { colour: 1 } }'))).rejects.toThrow(
      /colour/
    );
    for (const rules of ['{ $where: "1" }', '{ $or: [{ $expr: { $function: {} } }] }']) {
      await expect((async () => test(adapter, 'large', ejson(rules)))()).rejects.toMatchObject({
        code: 'MONGO_UNSUPPORTED'
      });
    }
  });

  it('names every rule a document breaks', async () => {
    await app
      .db(LAB_DATABASE)
      .collection<{ _id: number; [name: string]: unknown }>(nameOf('reasons'))
      .insertMany([
        { _id: 1, age: 'x', items: [{ sku: 1 }], extra: 1 },
        { _id: 2, age: new Int32(-1), name: 'ok', items: [] },
        { _id: 3, age: new Int32(5), name: 'ok' }
      ]);
    const rules = `{ $jsonSchema: {
      bsonType: "object", required: ["name", "age"], additionalProperties: false,
      properties: {
        _id: {}, name: { bsonType: "string" },
        age: { bsonType: ["int", "null"], minimum: 0, exclusiveMinimum: true },
        items: { items: { required: ["qty"], properties: { sku: { bsonType: "string" } } } }
      }
    } }`;
    const { failing, first } = await test(adapter, 'reasons', ejson(rules));
    expect(failing).toBe(2);
    const failedOf = (at: number) =>
      first[at].failed.map(({ path, rule }) => `${path} ${rule}`.trim());
    expect(failedOf(0)).toEqual([
      'name is required',
      'has a field the rules do not name',
      'age must be int or null',
      'items[].qty is required',
      'items[].sku must be string'
    ]);
    expect(failedOf(1)).toEqual(['age must match minimum: 0, exclusiveMinimum: true']);
    expect(first[1].documentEjson).toContain('"age":{"$numberInt":"-1"}');
  });

  it('gives a document that is too large to show without its text', async () => {
    const collection = app.db(LAB_DATABASE).collection(nameOf('heavy'));
    await collection.insertOne({ body: 'x'.repeat(100 * 1024) });
    const { first } = await test(adapter, 'heavy', ejson('{ n: 1 }'));
    expect(first).toHaveLength(1);
    expect(first[0].documentEjson).toBeUndefined();
    expect(first[0].failed).toHaveLength(1);
  });

  // ── What the server does with documents that break the rules ──

  it('leaves such documents alone under moderate, and refuses their changes under strict', async () => {
    const collection = app
      .db(LAB_DATABASE)
      .collection<{ _id: number; [name: string]: unknown }>(nameOf('levels'));
    await collection.insertMany([
      { _id: 1, n: 'bad' },
      { _id: 2, n: new Int32(1) }
    ]);
    const moderate: MongoValidationRules = {
      validatorEjson: ejson('{ $jsonSchema: { properties: { n: { bsonType: "int" } } } }'),
      level: 'moderate',
      action: 'error'
    };
    // The check counts what moderate skips.
    expect((await test(adapter, 'levels', moderate.validatorEjson ?? '')).failing).toBe(1);
    await save(admin, 'levels', NO_RULES, moderate);
    await collection.updateOne({ _id: 1 }, { $set: { other: 1 } });
    await expect(collection.updateOne({ _id: 2 }, { $set: { n: 'worse' } })).rejects.toMatchObject({
      code: 121
    });

    await save(admin, 'levels', moderate, { ...moderate, level: 'strict' });
    await expect(collection.updateOne({ _id: 1 }, { $set: { other: 2 } })).rejects.toMatchObject({
      code: 121
    });
    await collection.updateOne({ _id: 1 }, { $set: { n: new Int32(2) } });
  });

  // ── A draft from the schema ──

  it('drafts rules that every document meets, with and without choices', async () => {
    const analysis = await analyseSchema(adapter, target('varied'), 'full');
    expect(analysis.choices).toEqual([{ path: 'text', values: ['a', 'b'] }]);
    for (const choices of [undefined, analysis.choices]) {
      const draft = writeEjson(draftValidator(analysis.schema, { choices }));
      const { checked, first } = await test(adapter, 'varied', draft);
      expect(first.flatMap(({ failed }) => failed)).toEqual([]);
      expect([checked, first.length]).toEqual([VARIED.length, 0]);
      const rules = { ...NO_RULES, validatorEjson: draft };
      const { rules: loaded } = await read(adapter, 'varied');
      expect(await save(admin, 'varied', loaded, rules)).toEqual({ kind: 'saved', rules });
    }
    // The rules say something: a document of another shape is refused.
    const collection = app.db(LAB_DATABASE).collection(nameOf('varied'));
    await expect(collection.insertOne({ text: 'c' })).rejects.toMatchObject({ code: 121 });

    // A draft of a collection that has rules is made from them and the documents.
    const again = await analyseSchema(adapter, target('varied'), 'full');
    const draft = draftValidator(again.schema);
    expect((await test(adapter, 'varied', writeEjson(draft))).failing).toBe(0);
    expect(shellText(readEjsonObject(writeEjson(draft)))).toBe(shellText(draft));
  });
});

describe.runIf(isFullLab)('validation on a secondary', () => {
  it('reads and checks, and says why it cannot save', async () => {
    const primary = await labClient(27118);
    const secondary = await connectToLab(27119);
    const collection = primary.db(LAB_DATABASE).collection(nameOf('secondary'));
    try {
      await collection.insertOne({ n: 1 }, { writeConcern: { w: 2 } });
      expect((await read(secondary, 'secondary')).saveRefusal).toMatch(/secondary/);
      expect((await test(secondary, 'secondary', ejson('{ n: 2 }'))).failing).toBe(1);
    } finally {
      await collection.drop();
      await Promise.all([secondary.disconnect(), primary.close()]);
    }
  });
});
