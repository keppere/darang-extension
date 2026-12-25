import { randomUUID } from 'node:crypto';
import {
  BSON,
  Double,
  Int32,
  Long,
  type Collection,
  type Document,
  type MongoClient
} from 'mongodb';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type {
  MongoChange,
  MongoChangesItem,
  MongoChangesRequest
} from '@ext/dialect-mongodb/shared/changes';
import type { MongoAdapter } from './MongoAdapter';
import { openChanges } from './mongoChanges';
import { startLossyProxy, type LossyProxy } from './testing/lossyProxy';
import {
  connectToLab,
  isFullLab,
  isLabUp,
  LAB_DATABASE as database,
  labClient,
  TOPOLOGIES
} from './testing/mongoLab';

/** A router sends a change once every shard's clock has passed it, which takes ten seconds where nothing else happens. */
const WAIT = { timeout: 30_000, interval: 50 };
const TEST_TIMEOUT = 90_000;

const ALL: Pick<MongoChangesRequest, 'database' | 'kinds' | 'withDocuments'> = {
  database,
  kinds: ['insert', 'update', 'delete'],
  withDocuments: true
};

/** A window that takes everything. */
function watch(adapter: MongoAdapter, req: Partial<MongoChangesRequest>) {
  const items: MongoChangesItem[] = [];
  const errors: unknown[] = [];
  const controller = new AbortController();
  void openChanges(
    adapter,
    { ...ALL, ...req },
    { push: item => items.push(item), fail: err => errors.push(err) },
    { streamId: randomUUID(), signal: controller.signal }
  );
  const changes = (): MongoChange[] =>
    items.flatMap(item => (item.kind === 'change' ? [item.change] : []));
  return {
    items,
    errors,
    changes,
    has: (kind: MongoChangesItem['kind']) => items.some(item => item.kind === kind),
    position: () =>
      items.flatMap(item => ('positionEjson' in item ? [item.positionEjson] : [])).at(-1),
    close: () => controller.abort()
  };
}

const keys = (changes: readonly MongoChange[]) => changes.map(({ keyEjson }) => keyEjson);
const key = (_id: string) => JSON.stringify({ _id });

describe.skipIf(!isLabUp).each(TOPOLOGIES.filter(([name]) => name !== 'standalone'))(
  'changes of a %s',
  { timeout: TEST_TIMEOUT },
  (name, port) => {
    let adapter: MongoAdapter;
    let client: MongoClient;
    let root: MongoClient;
    let collection: string;
    let native: Collection<{ _id: string } & Document>;
    const open: { close(): void }[] = [];
    const made: string[] = [];

    const start = async (on: MongoAdapter, req: Partial<MongoChangesRequest> = {}) => {
      const watched = watch(on, { collection, ...req });
      open.push(watched);
      await vi.waitFor(() => expect(watched.has('watching')).toBe(true), WAIT);
      return watched;
    };

    beforeAll(async () => {
      [adapter, client, root] = await Promise.all([
        connectToLab(port),
        labClient(port),
        labClient(port, 'root')
      ]);
    });

    async function newCollection(options = {}) {
      collection = `m11_${process.pid}_${randomUUID().slice(0, 8)}`;
      made.push(collection);
      native = await client.db(database).createCollection<{ _id: string }>(collection, options);
    }

    afterEach(() => {
      for (const watched of open.splice(0)) watched.close();
    });

    afterAll(async () => {
      await Promise.all(made.map(each => client.db(database).dropCollection(each)));
      await Promise.all([adapter?.disconnect(), client?.close(), root?.close()]);
    });

    it('sends inserts, updates, replacements and deletes with their exact types', async () => {
      await newCollection();
      const watched = await start(adapter);
      await native.insertOne({ _id: 'a', '2': new Double(1), '1': Long.fromNumber(5), x: 'x' });
      await native.updateOne({ _id: 'a' }, { $set: { n: new Int32(3) }, $unset: { x: 1 } });
      await native.replaceOne({ _id: 'a' }, { n: 4 });
      await native.insertOne({ _id: 'b' });
      await native.deleteOne({ _id: 'b' });
      await vi.waitFor(() => expect(watched.changes()).toHaveLength(5), WAIT);
      const [inserted, updated, replaced, , deleted] = watched.changes();
      expect(inserted).toMatchObject({ operation: 'insert', collection, keyEjson: key('a') });
      expect(Math.abs(inserted.at - Date.now())).toBeLessThan(60_000);
      expect(inserted.documentEjson).toContain('{"$numberDouble":"1.0"}');
      expect(inserted.documentEjson).toContain('{"$numberLong":"5"}');
      expect(updated.updateEjson).toContain('"updatedFields":{"n":{"$numberInt":"3"}}');
      expect(updated.updateEjson).toContain('"removedFields":["x"]');
      expect(updated.documentEjson).toBeDefined();
      expect(replaced.operation).toBe('replace');
      expect(deleted).toMatchObject({ operation: 'delete', keyEjson: key('b') });
      expect(deleted.documentEjson).toBeUndefined();
      expect(watched.errors).toEqual([]);
    });

    it('gives the document from before a change where the collection keeps it', async () => {
      await newCollection({ changeStreamPreAndPostImages: { enabled: true } });
      const watched = await start(adapter);
      await native.insertOne({ _id: 'a', state: 'old' });
      await native.updateOne({ _id: 'a' }, { $set: { state: 'new' } });
      await native.deleteOne({ _id: 'a' });
      await vi.waitFor(() => expect(watched.changes()).toHaveLength(3), WAIT);
      expect(watched.changes().map(change => change.beforeEjson)).toEqual([
        undefined,
        '{"_id":"a","state":"old"}',
        '{"_id":"a","state":"new"}'
      ]);
    });

    it('sends only the kinds and documents asked for', async () => {
      await newCollection();
      const filterEjson = '{"fullDocument.state":"open"}';
      const watched = await start(adapter, { kinds: ['insert'], filterEjson });
      await native.insertMany([
        { _id: 'a', state: 'open' },
        { _id: 'b', state: 'shut' },
        { _id: 'c', state: 'open' }
      ]);
      await native.updateOne({ _id: 'b' }, { $set: { state: 'open' } });
      await native.insertOne({ _id: 'd', state: 'open' });
      await vi.waitFor(() => expect(watched.changes()).toHaveLength(3), WAIT);
      expect(keys(watched.changes())).toEqual(['a', 'c', 'd'].map(key));
    });

    it('watches a whole database', async () => {
      await newCollection();
      const watched = await start(adapter, { collection: undefined });
      await native.insertOne({ _id: 'a' });
      await vi.waitFor(
        () => expect(watched.changes().some(change => change.collection === collection)).toBe(true),
        WAIT
      );
    });

    it('goes on from a position, also one from before any change', async () => {
      await newCollection();
      const first = await start(adapter);
      first.close();
      await native.insertOne({ _id: 'while closed' });
      const second = await start(adapter, { positionEjson: first.position() });
      await vi.waitFor(() => expect(second.changes()).toHaveLength(1), WAIT);
      second.close();
      await native.insertOne({ _id: 'closed again' });
      const third = await start(adapter, { positionEjson: second.position() });
      await vi.waitFor(() => expect(third.changes()).toHaveLength(1), WAIT);
      expect(keys([...second.changes(), ...third.changes()])).toEqual(
        ['while closed', 'closed again'].map(key)
      );
    });

    /** Does `work` and gives the position of the change it makes, which the server looks for when a stream goes on. */
    async function positionOfChange(work: () => Promise<unknown>): Promise<string> {
      const stream = native.watch([]);
      try {
        await stream.tryNext();
        await work();
        const found = await vi.waitFor(async () => {
          const change = await stream.tryNext();
          expect(change).not.toBeNull();
          return change;
        }, WAIT);
        return BSON.EJSON.stringify(found?._id as Document, { relaxed: false });
      } finally {
        await stream.close();
      }
    }

    it('goes on from a change that another filter or other kinds leave out', async () => {
      await newCollection();
      const positionEjson = await positionOfChange(() =>
        native.insertOne({ _id: 'a', status: 'paid' })
      );
      await native.insertMany([
        { _id: 'b', status: 'paid' },
        { _id: 'c', status: 'open' }
      ]);
      await native.deleteOne({ _id: 'b' });
      const filtered = await start(adapter, {
        positionEjson,
        filterEjson: '{"fullDocument.status":"open"}'
      });
      const deletes = await start(adapter, { positionEjson, kinds: ['delete'] });
      await vi.waitFor(() => expect(filtered.changes()).toHaveLength(1), WAIT);
      await vi.waitFor(() => expect(deletes.changes()).toHaveLength(1), WAIT);
      expect(keys([...filtered.changes(), ...deletes.changes()])).toEqual(['c', 'b'].map(key));
      expect([...filtered.errors, ...deletes.errors]).toEqual([]);
    });

    it('goes on from an update whose document no longer passes the filter', async () => {
      await newCollection();
      await native.insertOne({ _id: 'a', status: 'paid' });
      const positionEjson = await positionOfChange(() =>
        native.updateOne({ _id: 'a' }, { $set: { status: 'open' } })
      );
      await native.updateOne({ _id: 'a' }, { $set: { status: 'paid' } });
      await native.insertOne({ _id: 'b', status: 'open' });
      const filterEjson = '{"fullDocument.status":"open"}';
      const watched = await start(adapter, { positionEjson, filterEjson });
      await vi.waitFor(() => expect(watched.changes()).toHaveLength(1), WAIT);
      expect(keys(watched.changes())).toEqual([key('b')]);
    });

    it('says that nothing more comes when the collection is dropped', async () => {
      await newCollection();
      const watched = await start(adapter);
      await native.insertOne({ _id: 'a' });
      await native.drop();
      await vi.waitFor(() => expect(watched.has('over')).toBe(true), WAIT);
      expect(watched.changes().map(change => change.operation)).toEqual(['insert', 'drop']);
      expect(watched.errors).toEqual([]);
    });

    it('reports what the server refuses', async () => {
      await newCollection();
      const watched = watch(adapter, { collection, filterEjson: '{"$nope":{"$numberInt":"1"}}' });
      await vi.waitFor(() => expect(watched.errors).toHaveLength(1), WAIT);
      const refused = watch(adapter, {
        collection,
        filterEjson: '{"$expr":{"$_internalJsEmit":{}}}'
      });
      await vi.waitFor(() => expect(refused.errors).toHaveLength(1), WAIT);
      expect(refused.errors[0]).toMatchObject({ code: 'MONGO_REFUSED' });
    });

    /** The operations and waiting cursors of the server that watch this collection. */
    async function cursorsOnServer(): Promise<number> {
      const found = await root
        .db('admin')
        .aggregate([
          { $currentOp: { allUsers: true, idleCursors: true, localOps: true } },
          { $match: { ns: `${database}.${collection}`, type: { $in: ['op', 'idleCursor'] } } }
        ])
        .toArray();
      return found.length;
    }

    it('ends on the server when the window closes it', async () => {
      await newCollection();
      const watched = await start(adapter);
      expect(await cursorsOnServer()).toBeGreaterThan(0);
      watched.close();
      await vi.waitFor(async () => expect(await cursorsOnServer()).toBe(0), {
        timeout: 3_000,
        interval: 100
      });
    });

    describe('when the connection drops', () => {
      let proxy: LossyProxy;
      let lossy: MongoAdapter;

      beforeAll(async () => {
        proxy = await startLossyProxy(port);
        lossy = await connectToLab(proxy.port, {
          connectTimeoutSec: 2,
          mongoOptions: { uriOptions: 'directConnection=true' }
        });
      });
      afterAll(async () => {
        await lossy?.disconnect();
        await proxy?.close();
      });

      it('loses and repeats nothing', async () => {
        await newCollection();
        const watched = await start(lossy);
        await native.insertOne({ _id: 'before' });
        await vi.waitFor(() => expect(watched.changes()).toHaveLength(1), WAIT);
        proxy.loseNext('getMore', 'before', false);
        await native.insertOne({ _id: 'during' });
        await vi.waitFor(() => expect(watched.changes()).toHaveLength(2), WAIT);
        await native.insertOne({ _id: 'after' });
        await vi.waitFor(() => expect(watched.changes()).toHaveLength(3), WAIT);
        expect(keys(watched.changes())).toEqual(['before', 'during', 'after'].map(key));
      });

      it('goes on by itself from a change that no longer passes the filter', async () => {
        await newCollection();
        const filterEjson = '{"fullDocument.status":"open"}';
        const watched = await start(lossy, { filterEjson });
        const expected: string[] = [];
        for (const _id of ['a', 'b', 'c']) {
          await native.insertOne({ _id, status: 'open' });
          expected.push(key(_id));
          await vi.waitFor(() => expect(keys(watched.changes())).toEqual(expected), WAIT);
          await native.updateOne({ _id }, { $set: { n: 1 } });
          expected.push(key(_id));
          await vi.waitFor(() => expect(keys(watched.changes())).toEqual(expected), WAIT);
          proxy.cut();
          await native.updateOne({ _id }, { $set: { status: 'paid' } });
          proxy.restore();
        }
        expect(watched.errors).toEqual([]);
      });

      it('goes on after the server could not be reached for a while', async () => {
        await newCollection();
        const watched = await start(lossy);
        proxy.loseNext('getMore', 'after', true);
        await vi.waitFor(() => expect(watched.has('reconnecting')).toBe(true), WAIT);
        await native.insertMany([{ _id: 'a' }, { _id: 'b' }]);
        proxy.restore();
        await vi.waitFor(() => expect(watched.changes()).toHaveLength(2), WAIT);
        expect(keys(watched.changes())).toEqual(['a', 'b'].map(key));
        const states = watched.items.flatMap(({ kind }) => (kind === 'change' ? [] : [kind]));
        expect(states).toEqual(['watching', 'reconnecting', 'watching']);
        expect(watched.errors).toEqual([]);
      });
    });

    it.runIf(name === 'replica set')('refuses JavaScript on a read-only connection', async () => {
      await newCollection();
      const readOnly = await connectToLab(port, { mongoOptions: { readOnly: true } });
      try {
        const filterEjson = '{"$expr":{"$function":{"body":"x","args":[],"lang":"js"}}}';
        const watched = watch(readOnly, { collection, filterEjson });
        await vi.waitFor(() => expect(watched.errors).toHaveLength(1), WAIT);
        expect(watched.errors[0]).toMatchObject({ code: 'MONGO_READ_ONLY' });
      } finally {
        await readOnly.disconnect();
      }
    });
  }
);

describe.runIf(isFullLab)('changes of a standalone server', () => {
  it('are refused with a reason', async () => {
    const adapter = await connectToLab(27117);
    try {
      const { errors } = watch(adapter, { collection: 'any' });
      await vi.waitFor(() => expect(errors).toHaveLength(1));
      expect(errors[0]).toMatchObject({
        code: 'MONGO_NO_CHANGE_STREAMS',
        message: expect.stringContaining('replica set')
      });
    } finally {
      await adapter.disconnect();
    }
  });
});
