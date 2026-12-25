import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { MongoClient } from 'mongodb';
import type { FieldInfo, QueryResult } from '@shared/types/query.types';
import type { QueryExecOptions } from '@host/worker/dialect';
import type { MongoAdapter } from './MongoAdapter';
import {
  connectToLab,
  insertNumbered,
  isLabUp,
  LAB_DATABASE as DATABASE,
  labClient,
  SLOW_FILTER,
  TOPOLOGIES
} from './testing/mongoLab';

/** `app` may use one database, so every collection has a name of this run. */
const PREFIX = `m4_${process.pid}_`;

describe.skipIf(!isLabUp).each(TOPOLOGIES)('MongoDB queries on a %s', (_name, port) => {
  let adapter: MongoAdapter;
  let root: MongoClient;

  const own = (text: string) =>
    text.replace(
      /\bdb\.(orders|writes|partial|many|refused|doomed|unparsed|slow|halfway|batches|numbered|changed|texts|told)\b/g,
      `db.${PREFIX}$1`
    );
  const run = (text: string, opts?: QueryExecOptions): Promise<QueryResult> =>
    adapter.query(own(text), undefined, DATABASE, undefined, undefined, 'mongo', undefined, opts);
  const confirmed = (text: string) => run(text, { confirmed: true });
  const codeOf = (work: Promise<unknown>) =>
    work.then(
      () => 'it ran',
      (err: Error & { code?: string }) => err.code
    );
  const rowsOf = async (text: string) => (await run(text)).rows;

  beforeAll(async () => {
    root = await labClient(port, 'root');
    adapter = await connectToLab(port);
    await run(`db.orders.insertMany([
      { _id: 1, status: "paid", total: 10, at: ISODate("2026-01-02T03:04:05.678Z") },
      { _id: 2, status: "open", total: 20, note: null },
      { _id: 3, status: "paid", total: NumberLong("9007199254740993"), items: [{ sku: "a" }] }
    ])`);
  });

  afterAll(async () => {
    await adapter?.disconnect();
    const db = root?.db(DATABASE);
    for (const { name } of (await db?.listCollections({}, { nameOnly: true }).toArray()) ?? []) {
      if (name.startsWith(PREFIX)) await db.dropCollection(name);
    }
    await root?.close();
  });

  it('finds documents as rows', async () => {
    const { rows, fields } = await run('db.orders.find({ status: "paid" }).sort({ _id: 1 })');
    expect(fields.map(({ name, type }) => [name, type])).toEqual([
      ['_id', 'int'],
      ['status', 'string'],
      ['total', 'number'],
      ['at', 'date'],
      ['items', 'array']
    ]);
    expect(rows).toStrictEqual([
      { _id: 1, status: 'paid', total: 10, at: '2026-01-02T03:04:05.678+00:00' },
      {
        _id: 3,
        status: 'paid',
        total: '9007199254740993',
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
    expect(
      await rowsOf(`db.runCommand({ find: "${PREFIX}orders", filter: { _id: 1 } })`)
    ).toMatchObject([{ _id: 1 }]);
    expect(JSON.stringify(await rowsOf('db.getCollectionNames()'))).toContain(`${PREFIX}orders`);
  });

  it('lists, creates, hides and drops indexes', async () => {
    await run('db.orders.createIndex({ status: 1, total: -1 }, { name: "by_status" })');
    const names = async () => JSON.stringify(await rowsOf('db.orders.getIndexes()'));
    expect(await names()).toContain('by_status');
    // `app` may not change an index.
    const admin = await connectToLab(port, { user: 'root' });
    try {
      await admin.query(
        own('db.orders.hideIndex("by_status")'),
        undefined,
        DATABASE,
        undefined,
        undefined,
        'mongo',
        undefined,
        { confirmed: true }
      );
    } finally {
      await admin.disconnect();
    }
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

  it('answers a write with one row and says what it did', async () => {
    const write = (text: string) => run(`db.told.${text}`);
    expect(await write('insertMany([{ _id: 1 }, { _id: 2 }])')).toMatchObject({
      rows: [{ insertedCount: 2, insertedIds: '[1, 2]' }],
      messages: ['2 inserted']
    });
    expect(await write('updateOne({ _id: 1 }, { $set: { a: 1 } })')).toMatchObject({
      rows: [{ matchedCount: 1, modifiedCount: 1, upsertedCount: 0 }],
      messages: ['1 matched, 1 modified']
    });
    const texts = async (text: string) => (await write(text)).messages;
    expect(await texts('updateOne({ _id: 1 }, { $set: { a: 1 } })')).toEqual([
      '1 matched, 0 modified'
    ]);
    expect(await texts('updateOne({ _id: 9 }, { $set: { a: 1 } })')).toEqual(['Nothing matched.']);
    expect(await texts('updateOne({ _id: 3 }, { $set: { a: 1 } }, { upsert: true })')).toEqual([
      '1 upserted'
    ]);
    expect(await texts('deleteOne({ _id: 3 })')).toEqual(['1 deleted']);
  });

  it('says why a result is empty', async () => {
    const texts = async (text: string) => (await run(text)).messages;
    const missing = [expect.stringMatching(/^There is no collection ".*ordres" in lab\.$/)];
    expect(await texts('db.ordres.find()')).toEqual(missing);
    expect(await texts('db.ordres.findOne()')).toEqual(missing);
    expect(await texts('db.ordres.aggregate([{ $match: {} }])')).toEqual(missing);
    expect(await texts('db.orders.find({ _id: 99 })')).toEqual(['No document matches.']);
    expect(await texts('db.orders.aggregate([{ $match: { _id: 99 } }])')).toEqual([
      'The pipeline gave no documents.'
    ]);
    expect(await texts('db.orders.find({ _id: 1 })')).toBeUndefined();
  });

  it('counts what a find-and-change has done', async () => {
    const change = (text: string) => run(`db.changed.${text}`);
    const upsert = await change(
      'findOneAndUpdate({ _id: 1 }, { $set: { a: 1 } }, { upsert: true })'
    );
    expect(upsert).toMatchObject({ affectedRows: 1, messages: ['A new document was inserted.'] });
    expect(await change('findOneAndReplace({ _id: 1 }, { a: 2 })')).toMatchObject({
      affectedRows: 1
    });
    expect(await change('findOneAndDelete({ _id: 1 })')).toMatchObject({ affectedRows: 1 });
    expect(await change('findOneAndDelete({ _id: 1 })')).toMatchObject({
      affectedRows: 0,
      messages: ['No document matches.']
    });
  });

  it('sorts by the score of a text search', async () => {
    await run('db.texts.insertMany([{ _id: 1, t: "tea" }, { _id: 2, t: "tea tea tea" }])');
    await run('db.texts.createIndex({ t: "text" })');
    const find = 'db.texts.find({ $text: { $search: "tea" } }, { _id: 1 })';
    expect(await rowsOf(`${find}.sort({ score: { $meta: "textScore" } })`)).toEqual([
      { _id: 2 },
      { _id: 1 }
    ]);
  });

  it('names an error of the server in every kind of read', async () => {
    expect(await codeOf(run('db.orders.find({ $bad: 1 })'))).toBe('BadValue');
    expect(await codeOf(run('db.orders.distinct("a", { $bad: 1 })'))).toBe('BadValue');
    expect(await codeOf(run('db.runCommand({ find: "a", filter: { $bad: 1 } })'))).toBe('BadValue');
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
      sql: own('db.orders.find({ _id: 1 })')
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
      own('db.many.find()'),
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
    const open = await root
      .db('admin')
      .aggregate([
        { $currentOp: { allUsers: true, idleCursors: true } },
        { $match: { type: 'idleCursor', ns: `${DATABASE}.${PREFIX}many` } }
      ])
      .toArray();
    expect(open).toEqual([]);
  });

  it('refuses writes on a read-only run and connection before anything runs', async () => {
    const text = 'db.refused.find(); db.refused.insertOne({ a: 1 })';
    expect(await codeOf(run(text, { readOnly: true, confirmed: true }))).toBe('MONGO_READ_ONLY');
    const readOnly = await connectToLab(port, { mongoOptions: { readOnly: true } });
    try {
      expect(await codeOf(readOnly.query(own(text), undefined, DATABASE))).toBe('MONGO_READ_ONLY');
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

  it('names the database it asks about', async () => {
    // Not `lab`, and none the login may use: should the question ever be lost, nothing may be lost with it.
    const question = adapter.query('db.dropDatabase()', undefined, 'no_such_database');
    expect(await messageOf(question)).toBe('It deletes the whole database "no_such_database".');
  });

  it('repeats no password or document when the server refuses a command', async () => {
    const refusal = (text: string) =>
      confirmed(text).then(
        () => 'it ran',
        (err: Error) => err.message
      );
    const createUser = 'db.runCommand({ createUser: "m4", pwd: "s3cret-Pa55", roles: [] })';
    expect(await refusal(createUser)).toMatch(/^Your user may not run createUser on the database/);
    expect(await refusal('db.orders.hideIndex("by_status")')).toMatch(
      /^Your user may not run collMod on .* such as dbAdmin\.$/
    );
  });

  it('refuses an internal operator on every connection, also after a yes', async () => {
    const reduce = '{ data: { k: 1, v: 1 }, eval: "function (k, v) { return 1; }" }';
    const text = `db.orders.aggregate([{ $group: { _id: null, n: { $_internalJsReduce: ${reduce} } } }])`;
    expect(await codeOf(run(text))).toBe('MONGO_REFUSED');
    expect(await codeOf(confirmed(text))).toBe('MONGO_REFUSED');
    expect(await codeOf(run(text, { readOnly: true }))).toBe('MONGO_REFUSED');
  });

  it('keeps the order of fields that are named by numbers', async () => {
    await run('db.numbered.insertOne({ _id: 1, v: { b: 1, "2": 1, "1": 1 } })');
    const read = 'db.numbered.find({ v: { b: 1, "2": 1, "1": 1 } })';
    const nested = `{ find: "${PREFIX}numbered", filter: { _id: 1 } }`;
    for (const text of [read, 'db.numbered.findOne()', `db.runCommand(${nested})`]) {
      const [row] = await rowsOf(text);
      expect(String(row.v).replace(/\s/g, '')).toBe('{b:1,"2":1,"1":1}');
    }
  });

  it('refuses text with a mistake, by its position, before anything runs', async () => {
    const work = run('db.unparsed.insertOne({ a: 1 })\ndb.unparsed.fnd()');
    await expect(work).rejects.toMatchObject({
      code: 'MONGO_SYNTAX',
      message: expect.stringMatching(/^Line 2, column \d+: /)
    });
    expect(await rowsOf('db.unparsed.countDocuments({})')).toEqual([{ count: 0 }]);
  });

  it('takes the options a run adds in every read command', async () => {
    const commands = [
      '{ count: "x" }',
      '{ distinct: "x", key: "a" }',
      '{ aggregate: "x", pipeline: [], cursor: {} }',
      '{ listCollections: 1 }',
      '{ listIndexes: "PREFIXorders" }',
      '{ collStats: "PREFIXorders" }',
      '{ dbStats: 1 }',
      '{ connectionStatus: 1 }',
      '{ buildInfo: 1 }',
      '{ hello: 1 }',
      '{ explain: { find: "x" } }'
    ];
    for (const command of commands) {
      const result = await run(`db.runCommand(${command.replace('PREFIX', PREFIX)})`);
      expect(result.fields.length, command).toBeGreaterThanOrEqual(0);
    }
  });

  const messageOf = (work: Promise<unknown>) => work.then(String, (err: Error) => err.message);

  it('says that a write of many documents may have stopped halfway', async () => {
    await run('db.halfway.insertMany([{ _id: 1, n: 1 }, { _id: 2, n: "text" }, { _id: 3, n: 1 }])');
    expect(await messageOf(confirmed('db.halfway.updateMany({}, { $inc: { n: 1 } })'))).toMatch(
      /\. The write may have stopped halfway: changes already made stay\.$/
    );
    expect(await rowsOf('db.halfway.countDocuments({ n: 2 })')).toEqual([{ count: 1 }]);
  });

  it('names what a batch has written before the server refused the rest', async () => {
    await run('db.batches.insertOne({ _id: "there" })');
    const insert = (documents: string) => messageOf(run(`db.batches.insertMany([${documents}])`));
    expect(await insert('{ _id: "new" }, { _id: "there" }')).toMatch(
      /E11000.*\. Changes already made stay: 1 inserted\.$/s
    );
    expect(await insert('{ _id: "there" }')).toMatch(/E11000.*\. Nothing was written\.$/s);
  });

  describe('Stop', () => {
    const slow = JSON.stringify(SLOW_FILTER);
    const running = () =>
      root
        .db('admin')
        .aggregate([
          { $currentOp: { allUsers: true } },
          { $match: { ns: `${DATABASE}.${PREFIX}slow` } }
        ])
        .toArray();
    const until = (count: 'some' | 'none') =>
      vi.waitFor(async () => expect((await running()).length > 0).toBe(count === 'some'), {
        timeout: 5_000,
        interval: 50
      });

    beforeAll(() => insertNumbered(root.db(DATABASE).collection(`${PREFIX}slow`), 3_000));

    it.each([
      ['a slow read', `db.slow.find(${slow})`, 'Query execution cancelled.'],
      [
        'a slow write',
        `db.slow.updateMany(${slow}, { $set: { touched: true } })`,
        'Stopped. The write may have stopped halfway: changes already made stay.'
      ]
    ])('ends %s on the server and lets the next query run', async (_what, text, message) => {
      const work = messageOf(run(text, { queryId: 'q1', confirmed: true }));
      await until('some');
      expect(await adapter.cancelQuery('another')).toBe(false);
      expect(await adapter.cancelQuery('q1')).toBe(true);
      expect(await work).toBe(message);
      await until('none');
      expect(await adapter.cancelQuery('q1')).toBe(false);

      const touched = await rowsOf('db.slow.countDocuments({ touched: true })');
      expect(touched[0].count).toBeLessThan(3_000);
      expect(await rowsOf('db.slow.countDocuments({ touched: true })')).toEqual(touched);
    });

    it('stops every query of the connection, and the statements after the running one', async () => {
      const work = codeOf(run(`db.slow.find(${slow}); db.writes.insertOne({ _id: "after stop" })`));
      await until('some');
      await adapter.terminate();
      expect(await work).toBe('ECANCEL');
      expect(await rowsOf('db.writes.countDocuments({ _id: "after stop" })')).toEqual([
        { count: 0 }
      ]);
    });
  });
});
