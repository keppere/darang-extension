import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import type { FieldInfo, QueryResult } from '@shared/types/query.types';
import type { QueryExecOptions } from '@host/worker/dialect';
import { MongoAdapter } from './MongoAdapter';

// Runs against the MongoDB lab, as MongoAdapter.integration.test.ts does.
const LAB = process.env.MONGO_LAB_KEYS;
const PASSWORD = '123456';
const DATABASE = `m4_${process.pid}`;

const SERVERS = [
  ['standalone', 27117],
  ['replica set', 27118],
  ['sharded cluster', 27120]
] as const;

describe.skipIf(!LAB).each(SERVERS)('MongoDB queries on a %s', (_name, port) => {
  const adapter = new MongoAdapter();
  const config: ConnectionConfig = {
    id: `m4-${port}`,
    name: 'MongoDB',
    dialect: 'mongodb',
    host: 'localhost',
    port,
    user: 'root'
  };

  const run = (text: string, opts?: QueryExecOptions): Promise<QueryResult> =>
    adapter.query(text, undefined, DATABASE, undefined, undefined, 'mongo', undefined, opts);
  const confirmed = (text: string) => run(text, { confirmed: true });
  const codeOf = (work: Promise<unknown>) =>
    work.then(
      () => 'it ran',
      (err: Error & { code?: string }) => err.code
    );
  const rowsOf = async (text: string) => (await run(text)).rows;

  beforeAll(async () => {
    await adapter.connect(config, PASSWORD);
    await run(`db.orders.insertMany([
      { _id: 1, status: "paid", total: 10, at: ISODate("2026-01-02T03:04:05.678Z") },
      { _id: 2, status: "open", total: 20, note: null },
      { _id: 3, status: "paid", total: NumberLong("9007199254740993"), items: [{ sku: "a" }] }
    ])`);
  });

  afterAll(async () => {
    await confirmed('db.dropDatabase()');
    await adapter.disconnect();
  });

  it('finds documents as rows', async () => {
    const { rows, fields } = await run('db.orders.find({ status: "paid" }).sort({ _id: 1 })');
    expect(fields.map(({ name, type }) => [name, type])).toEqual([
      ['_id', 'int'],
      ['status', 'string'],
      ['total', 'mixed'],
      ['at', 'date'],
      ['items', 'array']
    ]);
    expect(rows).toStrictEqual([
      { _id: 1, status: 'paid', total: 10, at: '2026-01-02T03:04:05.678+00:00', items: undefined },
      {
        _id: 3,
        status: 'paid',
        total: 'NumberLong("9007199254740993")',
        at: undefined,
        items: '[{ sku: "a" }]'
      }
    ]);
  });

  it('answers counts, distinct values, one document and none', async () => {
    expect(await rowsOf('db.orders.countDocuments({ status: "paid" })')).toEqual([{ count: 2 }]);
    expect(await rowsOf('db.orders.estimatedDocumentCount()')).toEqual([{ count: 3 }]);
    expect(await rowsOf('db.orders.distinct("status")')).toEqual(
      expect.arrayContaining([{ value: 'paid' }, { value: 'open' }])
    );
    expect(await rowsOf('db.orders.findOne({ _id: 2 })')).toMatchObject([{ _id: 2, note: null }]);
    expect(await run('db.orders.findOne({ _id: 9 })')).toMatchObject({
      rows: [],
      messages: ['No document matches.']
    });
  });

  it('aggregates and explains', async () => {
    expect(
      await rowsOf(
        'db.orders.aggregate([{ $group: { _id: "$status", n: { $sum: 1 } } }, { $sort: { _id: 1 } }])'
      )
    ).toEqual([
      { _id: 'open', n: 1 },
      { _id: 'paid', n: 2 }
    ]);
    const plan = JSON.stringify(await rowsOf('db.orders.find({ _id: 1 }).explain()'));
    expect(plan).toContain('queryPlanner');
  });

  it('runs commands of the database and of admin', async () => {
    expect(JSON.stringify(await rowsOf('db.runCommand({ ping: 1 })'))).toContain('ok');
    expect(JSON.stringify(await rowsOf('db.adminCommand({ buildInfo: 1 })'))).toContain('version');
    expect(await rowsOf('db.runCommand({ find: "orders", filter: { _id: 1 } })')).toMatchObject([
      { _id: 1 }
    ]);
    expect(JSON.stringify(await rowsOf('db.getCollectionNames()'))).toContain('orders');
  });

  it('lists, creates, hides and drops indexes', async () => {
    await run('db.orders.createIndex({ status: 1, total: -1 }, { name: "by_status" })');
    const names = async () => JSON.stringify(await rowsOf('db.orders.getIndexes()'));
    expect(await names()).toContain('by_status');
    await confirmed('db.orders.hideIndex("by_status")');
    expect(await names()).toContain('hidden');
    expect(await codeOf(confirmed('db.orders.dropIndex("*")'))).not.toBe('it ran');
    await confirmed('db.orders.dropIndex("by_status")');
    expect(await names()).not.toContain('by_status');
  });

  it('writes and reports what changed', async () => {
    const inserted = await run('db.writes.insertMany([{ _id: 1 }, { _id: 2 }, { _id: 3 }])');
    expect(inserted.affectedRows).toBe(3);
    expect(
      (await run('db.writes.updateMany({ _id: { $lt: 3 } }, { $set: { a: 1 } })')).affectedRows
    ).toBe(2);
    expect(
      await rowsOf('db.writes.findOneAndUpdate({ _id: 1 }, { $inc: { a: 1 } })')
    ).toMatchObject([{ _id: 1 }]);
    expect((await run('db.writes.replaceOne({ _id: 2 }, { b: 1 })')).affectedRows).toBe(1);
    expect((await run('db.writes.deleteOne({ _id: 2 })')).affectedRows).toBe(1);
    const bulk = `db.writes.bulkWrite([
      { insertOne: { document: { _id: 9 } } }, { deleteOne: { filter: { _id: 3 } } }
    ])`;
    expect((await run(bulk)).affectedRows).toBe(2);
    expect(await rowsOf('db.writes.find().sort({ _id: 1 })')).toMatchObject([
      { _id: 1, a: 2 },
      { _id: 9 }
    ]);
  });

  it('says how far a write came that failed on the way', async () => {
    const err = await run('db.partial.insertMany([{ _id: 1 }, { _id: 2 }, { _id: 1 }])').then(
      () => undefined,
      (reason: Error) => reason
    );
    expect(err?.message).toMatch(/\b2\b/);
    expect(await rowsOf('db.partial.countDocuments({})')).toEqual([{ count: 2 }]);
  });

  it('runs statements in order, one result each, and names the one that failed', async () => {
    const result = await run('db.orders.countDocuments({}); db.orders.find({ _id: 1 })');
    expect(result.rows).toEqual([{ count: 3 }]);
    expect(result.additionalResults).toHaveLength(1);
    expect(result.additionalResults?.[0]).toMatchObject({
      rows: [{ _id: 1 }],
      sql: 'db.orders.find({ _id: 1 })'
    });
    await expect(run('db.orders.find(); db.orders.find({ $bad: 1 })')).rejects.toThrow(
      /Statement 2 of 2/
    );
  });

  it('streams rows in batches and stops at the row cap', async () => {
    const many = Array.from({ length: 1_200 }, (_, i) => `{ _id: ${i} }`).join(', ');
    await run(`db.many.insertMany([${many}])`);
    const batches: number[] = [];
    let fields: FieldInfo[] = [];
    const result = await adapter.query(
      'db.many.find()',
      undefined,
      DATABASE,
      rows => batches.push(rows.length),
      found => {
        fields = found;
      },
      'mongo',
      undefined,
      { maxRows: 1_100 }
    );
    expect(batches).toEqual([500, 500, 100]);
    expect(fields.map(({ name }) => name)).toEqual(['_id']);
    expect(result).toMatchObject({ rows: [], rowCount: 1_100, truncated: true });

    // The cursor is closed: nothing of this read is left open on the server.
    const open = await rowsOf(`db.adminCommand({ aggregate: 1, cursor: {}, pipeline: [
      { $currentOp: { idleCursors: true } }, { $match: { type: "idleCursor", ns: "${DATABASE}.many" } }
    ] })`);
    expect(open).toEqual([]);
  });

  it('refuses writes on a read-only run and connection before anything runs', async () => {
    const text = 'db.refused.find(); db.refused.insertOne({ a: 1 })';
    expect(await codeOf(run(text, { readOnly: true, confirmed: true }))).toBe('MONGO_READ_ONLY');
    const readOnly = new MongoAdapter();
    await readOnly.connect({ ...config, mongoOptions: { readOnly: true } }, PASSWORD);
    try {
      expect(await codeOf(readOnly.query(text, undefined, DATABASE))).toBe('MONGO_READ_ONLY');
    } finally {
      await readOnly.disconnect();
    }
    expect(await rowsOf('db.refused.countDocuments({})')).toEqual([{ count: 0 }]);
  });

  it('asks before a dangerous command', async () => {
    await run('db.doomed.insertOne({ a: 1 })');
    expect(await codeOf(run('db.doomed.drop()'))).toBe('ECONFIRM');
    expect(await rowsOf('db.doomed.countDocuments({})')).toEqual([{ count: 1 }]);
    await confirmed('db.doomed.drop()');
    expect(await rowsOf('db.doomed.countDocuments({})')).toEqual([{ count: 0 }]);
  });

  it('refuses text with a mistake, by its position, before anything runs', async () => {
    const work = run('db.unparsed.insertOne({ a: 1 })\ndb.unparsed.fnd()');
    await expect(work).rejects.toMatchObject({
      code: 'MONGO_SYNTAX',
      message: expect.stringMatching(/^Line 2, column \d+: /)
    });
    expect(await rowsOf('db.unparsed.countDocuments({})')).toEqual([{ count: 0 }]);
  });

  it('names the fields of a collection from its documents', async () => {
    const columns = await adapter.getColumns(DATABASE, 'orders');
    expect(columns.map(({ name }) => name)).toEqual(
      expect.arrayContaining(['_id', 'status', 'total', 'at', 'items', 'items.sku'])
    );
    expect(columns.find(({ name }) => name === '_id')?.isPrimaryKey).toBe(true);
    expect(await adapter.getColumns(DATABASE, 'no_such_collection')).toEqual([]);
  });
});
