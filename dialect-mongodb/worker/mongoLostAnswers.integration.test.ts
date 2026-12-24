import { randomUUID } from 'node:crypto';
import type { Collection, Document, MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MongoWriteOutcome } from '@ext/dialect-mongodb/shared/ops';
import type { MongoAdapter } from './MongoAdapter';
import { applyEdits } from './mongoEdits';
import { insertDocuments } from './mongoInserts';
import { startLossyProxy, type LossyProxy } from './testing/lossyProxy';
import {
  connectToLab,
  isLabUp,
  LAB_DATABASE as database,
  labClient,
  TOPOLOGIES
} from './testing/mongoLab';

const kinds = (outcomes: readonly MongoWriteOutcome[]) => outcomes.map(({ kind }) => kind);

/** What a save says about itself when the connection breaks, against what the server really holds. */
describe.skipIf(!isLabUp).each(TOPOLOGIES)('a lost connection to a %s', (name, port) => {
  const isStandalone = name === 'standalone';
  let client: MongoClient;
  const made: string[] = [];

  beforeAll(async () => {
    client = await labClient(port);
  });

  afterAll(async () => {
    await Promise.all(made.map(collection => client.db(database).dropCollection(collection)));
    await client?.close();
  });

  async function throughProxy(
    work: (
      adapter: MongoAdapter,
      proxy: LossyProxy,
      collection: string,
      native: Collection
    ) => Promise<void>
  ): Promise<void> {
    const collection = `m2b_lost_${process.pid}_${randomUUID().slice(0, 8)}`;
    made.push(collection);
    const native = client.db(database).collection(collection);
    await native.insertOne({ _id: 'x', a: 'old' } as Document);
    const proxy = await startLossyProxy(port);
    const adapter = await connectToLab(proxy.port, { connectTimeoutSec: 1 });
    try {
      await work(adapter, proxy, collection, native);
    } finally {
      await adapter.disconnect();
      await proxy.close();
    }
  }

  const insertTwo = (adapter: MongoAdapter, collection: string, allOrNothing = false) =>
    insertDocuments(adapter, {
      database,
      collection,
      documentEjsons: ['{"_id":"a"}', '{"_id":"b"}'],
      allOrNothing
    });
  const editOne = (adapter: MongoAdapter, collection: string, allOrNothing = false) =>
    applyEdits(adapter, {
      database,
      collection,
      edits: [
        {
          loadedEjson: '{"_id":"x","a":"old"}',
          change: { kind: 'fields', edits: [{ kind: 'set', path: ['a'], valueEjson: '"new"' }] }
        }
      ],
      allOrNothing
    });

  it('does not call documents saved that the server never got', () =>
    throughProxy(async (adapter, proxy, collection, native) => {
      proxy.loseNext('insert', 'before', true);
      const { outcomes } = await insertTwo(adapter, collection);
      expect(kinds(outcomes)).toEqual(['unknown', 'unknown']);
      expect(await native.countDocuments()).toBe(1);
    }));

  it('does not call an edit failed that the server made', () =>
    throughProxy(async (adapter, proxy, collection, native) => {
      proxy.loseNext('update', 'after', true);
      expect(kinds((await editOne(adapter, collection)).outcomes)).toEqual(['unknown']);
      expect(await native.findOne()).toMatchObject({ a: 'new' });
    }));

  it('gets its answer from a second try only where the server knows it has done it', () =>
    throughProxy(async (adapter, proxy, collection, native) => {
      proxy.loseNext('update', 'after', false);
      const { outcomes } = await editOne(adapter, collection);
      expect(kinds(outcomes)).toEqual([isStandalone ? 'unknown' : 'done']);
      expect(await native.findOne()).toMatchObject({ a: 'new' });
    }));

  it.each([
    ['insertMany', '[{ _id: "a" }, { _id: "b" }]', 'insert', 3],
    ['bulkWrite', '[{ insertOne: { document: { _id: "a" } } }]', 'insert', 2],
    ['updateMany', '{ a: "old" }, { $set: { b: 1 } }', 'update', 1]
  ])('does not claim to know what a query did when the answer to %s is lost', (...args) =>
    throughProxy(async (adapter, proxy, collection, native) => {
      const [method, values, command, count] = args;
      proxy.loseNext(command, 'after', true);
      const work = adapter.query(`db.${collection}.${method}(${values})`, undefined, database);
      await expect(work).rejects.toMatchObject({
        message: expect.stringMatching(/\. The write may or may not have been applied\.$/)
      });
      expect(await native.countDocuments()).toBe(count);
    })
  );

  it('names what the batches of a query before the lost one have written', () =>
    throughProxy(async (adapter, proxy, collection) => {
      proxy.loseNext('delete', 'before', true);
      const text = `db.${collection}.bulkWrite([
        { insertOne: { document: { _id: "a" } } },
        { deleteOne: { filter: { _id: "x" } } }
      ])`;
      await expect(adapter.query(text, undefined, database)).rejects.toMatchObject({
        message: expect.stringMatching(
          /\. Changes already made stay: 1 inserted, and possibly more\.$/
        )
      });
    }));

  it.skipIf(isStandalone)('does not call a transaction failed that was committed', () =>
    throughProxy(async (adapter, proxy, collection, native) => {
      proxy.loseNext('commitTransaction', 'after', true);
      expect(kinds((await editOne(adapter, collection, true)).outcomes)).toEqual(['unknown']);
      expect(await native.findOne()).toMatchObject({ a: 'new' });
    })
  );

  it.skipIf(isStandalone)('knows that nothing is saved before the commit', () =>
    throughProxy(async (adapter, proxy, collection, native) => {
      // Reachable again, or the abandoned transaction would hold its locks for a minute.
      proxy.loseNext('insert', 'after', false);
      const { outcomes } = await insertTwo(adapter, collection, true);
      expect(kinds(outcomes)).toEqual(['failed', 'failed']);
      expect(outcomes[0]).toMatchObject({ message: expect.stringMatching(/^Nothing was saved/) });
      expect(await native.countDocuments()).toBe(1);
    })
  );
});
