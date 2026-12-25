import type { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { errorCode } from '@shared/utils/errors';
import { explainedQuery, type MongoExplainMode } from '@ext/dialect-mongodb/shared/explainOps';
import {
  readExplainPlan,
  type ExplainNode,
  type ExplainPlan
} from '@ext/dialect-mongodb/shared/explainPlan';
import { suggestIndex, type IndexSuggestion } from '@ext/dialect-mongodb/shared/indexSuggestion';
import { readEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import { parseMongoScript } from '@ext/dialect-mongodb/shared/mongoScript';
import type { MongoAdapter } from './MongoAdapter';
import { collectionInfo } from './mongoReads';
import { mongoExplainOps } from './ops.explain';
import { mongoIndexOps } from './ops.indexes';
import {
  connectToLab,
  isLabUp,
  LAB_DATABASE,
  labClient,
  shardCollection,
  TOPOLOGIES
} from './testing/mongoLab';

// Changing collections on a sharded 7.0 takes seconds when other tests run beside it.
vi.setConfig({ testTimeout: 30_000 });

const PREFIX = `m8a_${process.pid}`;
const ORDERS = `${PREFIX}_orders`;
const CUSTOMERS = `${PREFIX}_customers`;
const VIEW = `${PREFIX}_view`;
const WRITTEN = `${PREFIX}_written`;
const COUNT = 2_000;
const never = new AbortController().signal;

/** Every document takes the server a while, without JavaScript. */
const SLOW =
  '{ $expr: { $gte: [{ $reduce: { input: { $range: [0, 20000] }, initialValue: "$n", in: { $add: ["$$value", 1] } } }, 0] } }';

function queryOf(text: string) {
  const parsed = parseMongoScript(text);
  if (!parsed.ok) throw new Error(`${text}: ${parsed.error.message}`);
  const result = explainedQuery(parsed.statements[0].command);
  if (!result.ok) throw new Error(result.reason);
  return result.query;
}

async function explain(
  adapter: MongoAdapter,
  text: string,
  mode: MongoExplainMode = 'queryPlanner',
  { signal = never, confirmed = false } = {}
): Promise<ExplainPlan> {
  const req = { database: LAB_DATABASE, query: queryOf(text), mode, confirmed };
  const { replyEjson } = await mongoExplainOps['mongo.explain'].run(adapter, req, { signal });
  return readExplainPlan(readEjson(replyEjson));
}

const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => 'no error',
    (err: unknown) => errorCode(err)
  );

const nodesOf = (node: ExplainNode): ExplainNode[] => [node, ...node.children.flatMap(nodesOf)];
const stagesOf = (plan: ExplainPlan) => nodesOf(plan.root).map(({ stage }) => stage);

describe.skipIf(!isLabUp).each(TOPOLOGIES)('explain on a %s', (topology, port) => {
  let app: MongoClient;
  let root: MongoClient;
  let adapter: MongoAdapter;
  const isSharded = topology === 'sharded cluster';
  const collection = (name: string) => app.db(LAB_DATABASE).collection(name);

  /** On every shard too: `mongos` answers `$currentOp` for all of them. */
  const untilNothingRuns = () =>
    vi.waitFor(async () => {
      const onOrders = { $match: { active: true, ns: `${LAB_DATABASE}.${ORDERS}` } };
      const operations = await root
        .db('admin')
        .aggregate([{ $currentOp: { allUsers: true } }, onOrders])
        .toArray();
      expect(operations).toEqual([]);
    }, 3_000);

  beforeAll(async () => {
    app = await labClient(port);
    root = await labClient(port, 'root');
    adapter = await connectToLab(port);
    if (isSharded) await shardCollection(root, ORDERS, { n: 'hashed' });
    await collection(ORDERS).insertMany(
      Array.from({ length: COUNT }, (_, n) => ({
        n,
        status: `s${n % 20}`,
        city: `c${n % 7}`,
        total: (n * 37) % 1000,
        customer: n % 50
      }))
    );
    await collection(CUSTOMERS).insertMany(
      Array.from({ length: 50 }, (_, number) => ({ number, name: `Customer ${number}` }))
    );
    await app.db(LAB_DATABASE).createCollection(VIEW, {
      viewOn: ORDERS,
      pipeline: [{ $match: { status: 's1' } }]
    });
    // Sharding a collection is slow while other files use the lab.
  }, 60_000);

  afterAll(async () => {
    for (const name of [VIEW, ORDERS, CUSTOMERS, WRITTEN]) await collection(name).drop();
    await adapter.disconnect();
    await Promise.all([app.close(), root.close()]);
  }, 60_000);

  it('plans without running, and measures when asked', async () => {
    const text = `db.${ORDERS}.find({ status: "s1" }).sort({ total: 1 })`;
    const planned = await explain(adapter, text);
    expect(planned.executed).toBe(false);
    expect(planned.docsExamined).toBeUndefined();
    const measured = await explain(adapter, text, 'executionStats');
    expect(measured).toMatchObject({ executed: true, returned: 100, docsExamined: COUNT });
    expect(measured.flags).toEqual(expect.arrayContaining(['collectionScan', 'inMemorySort']));
  });

  it.runIf(isSharded)('has a branch for each shard', async () => {
    for (const text of [
      `db.${ORDERS}.find({ status: "s1" })`,
      `db.${ORDERS}.aggregate([{ $match: { status: "s1" } }, { $group: { _id: "$city" } }])`
    ]) {
      const plan = await explain(adapter, text, 'executionStats');
      const shards = nodesOf(plan.root).filter(({ stage }) => stage === 'SHARD');
      expect(new Set(shards.map(({ label }) => label)).size).toBe(2);
      expect(plan.docsExamined).toBe(COUNT);
    }
  });

  it('explains every kind of query', async () => {
    const filter = '{ status: "s1" }';
    const kinds = [
      `db.${ORDERS}.countDocuments(${filter})`,
      `db.${ORDERS}.distinct("city", ${filter})`,
      `db.${ORDERS}.findOne(${filter})`,
      `db.${VIEW}.find()`,
      `db.${ORDERS}.aggregate([{ $facet: { a: [{ $limit: 1 }], b: [{ $count: "n" }] } }])`
    ];
    for (const text of kinds) {
      const plan = await explain(adapter, text, 'executionStats');
      expect(plan.executed, text).toBe(true);
      expect(stagesOf(plan), text).toContain('COLLSCAN');
      expect(stagesOf(plan), text).not.toContain('UNKNOWN');
    }
  });

  it('shows the stages after the cursor, $lookup among them', async () => {
    const join = `{ $lookup: { from: "${CUSTOMERS}", localField: "customer", foreignField: "number", as: "who" } }`;
    const text = `db.${ORDERS}.aggregate([{ $match: { status: "s1" } }, ${join}, { $unwind: "$who" }, { $sort: { "who.name": 1 } }])`;
    const plan = await explain(adapter, text, 'executionStats');
    expect(stagesOf(plan).some(stage => /LOOKUP/i.test(stage))).toBe(true);
    expect(plan.returned ?? 100).toBe(100);
  });

  describe('never writes', () => {
    const outputs = [`{ $out: "${WRITTEN}" }`, `{ $merge: { into: "${WRITTEN}" } }`];
    const assertNothingWritten = async () => {
      expect(await collection(ORDERS).countDocuments({ hit: { $exists: true } })).toBe(0);
      expect(await collection(ORDERS).countDocuments({})).toBe(COUNT);
      const names = await app.db(LAB_DATABASE).listCollections({ name: WRITTEN }).toArray();
      expect(names).toEqual([]);
    };

    it.each(outputs)('with %s, which is only planned', async stage => {
      const text = `db.${ORDERS}.aggregate([{ $match: { n: 1 } }, ${stage}])`;
      expect((await explain(adapter, text)).executed).toBe(false);
      await assertNothingWritten();
      const measure = explain(adapter, text, 'executionStats', { confirmed: true });
      expect(await codeOf(measure)).toBe('MONGO_REFUSED');
      await assertNothingWritten();
    });

    it('with an update or a delete, of which only the filter is planned', async () => {
      for (const text of [
        `db.${ORDERS}.updateMany({ status: "s1" }, { $set: { hit: 1 } })`,
        `db.${ORDERS}.deleteMany({})`,
        `db.${ORDERS}.findOneAndDelete({ n: 1 })`,
        `db.${ORDERS}.replaceOne({ n: 1 }, { hit: 1 }, { upsert: true })`
      ]) {
        expect((await explain(adapter, text)).executed, text).toBe(false);
        const measure = explain(adapter, text, 'executionStats', { confirmed: true });
        expect(await codeOf(measure), text).toBe('MONGO_REFUSED');
      }
      await assertNothingWritten();
    });

    it('from the query mode either', async () => {
      const run = (text: string) =>
        codeOf(
          adapter.query(text, undefined, LAB_DATABASE, undefined, undefined, 'mongo', undefined, {
            confirmed: true
          })
        );
      const [out] = outputs;
      const aggregate = `{ aggregate: "${ORDERS}", pipeline: [${out}], cursor: {} }`;
      const update = `{ update: "${ORDERS}", updates: [{ q: {}, u: { $set: { hit: 1 } }, multi: true }] }`;
      for (const text of [
        `db.${ORDERS}.explain("executionStats").aggregate([${out}])`,
        `db.${ORDERS}.aggregate([${out}]).explain("allPlansExecution")`,
        `db.runCommand({ explain: ${aggregate}, verbosity: "executionStats" })`,
        `db.runCommand({ explain: ${aggregate} })`,
        `db.runCommand({ explain: ${update}, verbosity: "executionStats" })`
      ]) {
        expect(await run(text), text).toBe('MONGO_REFUSED');
      }
      for (const text of [
        `db.${ORDERS}.aggregate([${out}]).explain()`,
        `db.runCommand({ explain: ${aggregate}, verbosity: "queryPlanner" })`,
        `db.runCommand({ explain: ${update}, verbosity: "queryPlanner" })`
      ]) {
        expect(await run(text), text).toBe('no error');
      }
      await assertNothingWritten();
    });
  });

  it.each([
    `db.${ORDERS}.find(${SLOW}).maxTimeMS(200)`,
    `db.${ORDERS}.countDocuments(${SLOW}, { maxTimeMS: 200 })`,
    `db.${ORDERS}.distinct("n", ${SLOW}, { maxTimeMS: 200 })`,
    `db.${ORDERS}.aggregate([{ $match: ${SLOW} }], { maxTimeMS: 200 })`
  ])('ends at the time limit of the query: %s', async text => {
    const startedAt = Date.now();
    // The server answers with an error, or with a plan that says that the query failed.
    const problem = await explain(adapter, text, 'executionStats').then(
      plan => plan.error,
      (err: unknown) => String(err)
    );
    expect(problem).toMatch(/time limit/i);
    expect(problem).not.toContain('$reduce');
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    await untilNothingRuns();
  });

  it('stops on the server', async () => {
    const stop = new AbortController();
    const running = explain(adapter, `db.${ORDERS}.find(${SLOW})`, 'executionStats', {
      signal: stop.signal
    });
    setTimeout(() => stop.abort(), 200);
    expect(await codeOf(running)).toBe('MONGO_STOPPED');
    await untilNothingRuns();
    expect((await explain(adapter, `db.${ORDERS}.find()`)).executed).toBe(false);
  });

  it('asks before JavaScript runs, and a read-only connection never runs it', async () => {
    const text = `db.${ORDERS}.find({ $where: "this.n < 5" })`;
    expect(await codeOf(explain(adapter, text))).toBe('no error');
    expect(await codeOf(explain(adapter, text, 'executionStats'))).toBe('ECONFIRM');
    const plan = await explain(adapter, text, 'executionStats', { confirmed: true });
    expect(plan.returned).toBe(5);
    const readOnly = await connectToLab(port, { mongoOptions: { readOnly: true } });
    try {
      expect(await codeOf(explain(readOnly, text))).toBe('MONGO_READ_ONLY');
      expect(await codeOf(explain(readOnly, `db.${ORDERS}.deleteMany({ n: 1 })`))).toBe('no error');
    } finally {
      await readOnly.disconnect();
    }
  });

  describe('the suggested index', () => {
    const target = { database: LAB_DATABASE, collection: ORDERS };

    async function suggestionFor(text: string, plan: ExplainPlan): Promise<IndexSuggestion> {
      const [{ indexes }, info] = await Promise.all([
        mongoIndexOps['mongo.listIndexes'].run(adapter, target, { signal: never }),
        collectionInfo(adapter, target)
      ]);
      return suggestIndex({ query: queryOf(text), plan, indexes, collection: info });
    }

    it.each([
      `db.${ORDERS}.find({ status: "s1" })`,
      `db.${ORDERS}.find({ status: "s1", total: { $gt: 500 } }).sort({ n: -1 })`,
      `db.${ORDERS}.find({ status: { $in: ["s1", "s2"] } }).sort({ total: 1, n: -1 })`,
      `db.${ORDERS}.find({ city: /^c1/ }).sort({ city: -1 })`,
      `db.${ORDERS}.find().sort({ total: 1 })`,
      `db.${ORDERS}.find({ status: "S1" }).collation({ locale: "en", strength: 2 })`,
      `db.${ORDERS}.countDocuments({ status: "s1", total: { $lt: 100 } })`,
      `db.${ORDERS}.distinct("city", { status: "s1" })`,
      `db.${ORDERS}.distinct("city")`,
      `db.${ORDERS}.aggregate([{ $match: { status: "s1" } }, { $sort: { total: 1 } }, { $limit: 5 }])`,
      `db.${ORDERS}.deleteMany({ status: "s1", total: { $gte: 900 } })`
    ])('is used by %s', async text => {
      const suggestion = await suggestionFor(text, await explain(adapter, text));
      if (suggestion.kind === 'none') throw new Error(suggestion.reason);
      const { keys, collationEjson } = suggestion;
      const flags = { isUnique: false, isSparse: false, isHidden: false };
      const { name } = await mongoIndexOps['mongo.createIndex'].run(
        adapter,
        { ...target, keys, ...flags, ...(collationEjson && { collationEjson }) },
        { signal: never }
      );
      try {
        const plan = await explain(adapter, text);
        expect(nodesOf(plan.root).map(({ indexName }) => indexName)).toContain(name);
        expect(plan.flags).toEqual([]);
        expect(await suggestionFor(text, plan)).toMatchObject({ kind: 'none' });
      } finally {
        await collection(ORDERS).dropIndex(name);
      }
    });
  });
});
