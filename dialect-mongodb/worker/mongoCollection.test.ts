import { BSON, MongoServerError, ReadPreference, type MongoClient } from 'mongodb';
import { describe, expect, it } from 'vitest';
import type { MongoPlaceFacts } from './MongoAdapter.core';
import { readCollectionFacts } from './mongoCollection';
import type { MongoRun } from './mongoRuns';

const ROUTER: MongoPlaceFacts = {
  isSharded: true,
  hasTransactions: true,
  isDirectSecondary: false,
  isReadOnly: false
};
const TARGET = { database: 'shop', collection: 'orders' };
const RUN = { options: () => ({ comment: 'c', maxTimeMS: 1 }) } as unknown as MongoRun;

const refuse = (code: number) => () =>
  Promise.reject(new MongoServerError({ message: 'no', code }));
const UNAUTHORIZED = 13;
const UNKNOWN_STAGE = 40324;

interface Server {
  readonly list?: (options: { nameOnly: boolean }) => Promise<object[]>;
  readonly catalog?: () => Promise<object[]>;
  readonly config?: () => Promise<object | null>;
  readonly stats?: () => Promise<object>;
}

function facts(server: Server, about = ROUTER, target = TARGET) {
  const list =
    server.list ?? (async () => [{ name: 'orders', type: 'collection', options: {}, idIndex: {} }]);
  const client = {
    readPreference: ReadPreference.primary,
    db: () => ({
      listCollections: (_filter: object, options: { nameOnly: boolean }) => ({
        toArray: async () => (await list(options)).map(entry => BSON.serialize(entry))
      }),
      aggregate: () => ({ toArray: server.catalog ?? refuse(UNKNOWN_STAGE) }),
      collection: () => ({ findOne: server.config ?? refuse(UNAUTHORIZED) }),
      command: server.stats ?? refuse(UNAUTHORIZED)
    })
  };
  return readCollectionFacts(client as unknown as MongoClient, RUN, about, target);
}

describe('the shard key', () => {
  it('comes from the catalog that every user may read', async () => {
    const found = await facts({
      catalog: async () => [{ sharded: true, shardKey: { region: 1, 'x.y': 'hashed' } }]
    });
    expect(found.target.shardKey).toEqual(['region', 'x.y']);
    expect(found).toMatchObject({ idsMayRepeat: true });
    expect(found.editRefusal).toBeUndefined();
  });

  it('comes from the config database on a server without that catalog', async () => {
    const found = await facts({ config: async () => ({ key: { _id: 'hashed' } }) });
    expect(found.target.shardKey).toEqual(['_id']);
    expect(found.idsMayRepeat).toBe(false);
  });

  it('is none for a collection that is dropped, not sharded or only moved to another shard', async () => {
    const servers: Server[] = [
      { catalog: async () => [{ sharded: false }] },
      { config: async () => null },
      { config: async () => ({ key: { _id: 1 }, dropped: true }) },
      { config: async () => ({ key: { _id: 1 }, unsplittable: true }) },
      { stats: async () => ({ sharded: false }) }
    ];
    for (const server of servers) {
      const found = await facts(server);
      expect(found.target.shardKey).toBeUndefined();
      expect(found.editRefusal).toBeUndefined();
    }
  });

  it('refuses edits when the user cannot see it', async () => {
    for (const server of [{ stats: async () => ({ sharded: true }) }, {}]) {
      const found = await facts(server);
      expect(found.editRefusal).toContain('sharded');
      expect(found.idsMayRepeat).toBe(true);
    }
  });

  it('does not hide a failure that is no refusal', async () => {
    await expect(facts({ catalog: refuse(11601) })).rejects.toMatchObject({ code: 11601 });
  });
});

describe('the collection', () => {
  const REPLICA_SET = { ...ROUTER, isSharded: false };

  it('is still recognised by a user who may not list its options', async () => {
    const list: Server['list'] = async ({ nameOnly }) =>
      nameOnly ? [{ name: 'orders', type: 'view' }] : refuse(UNAUTHORIZED)();
    expect(await facts({ list }, REPLICA_SET)).toMatchObject({
      target: { collectionKind: 'view' },
      editRefusal: 'A view is read-only.',
      hasIdIndex: false
    });
  });

  it('may have no index on _id', async () => {
    const list = async () => [{ name: 'orders', type: 'collection', options: { capped: true } }];
    expect(await facts({ list }, REPLICA_SET)).toMatchObject({
      hasIdIndex: false,
      target: { capped: true }
    });
  });

  it('takes nothing on a read-only connection or in a database of the server itself', async () => {
    const readOnly = await facts({}, { ...REPLICA_SET, isReadOnly: true });
    expect(readOnly.editRefusal).toBe('This connection is read-only.');
    expect(readOnly.insertRefusal).toBe('This connection is read-only.');
    for (const database of ['config', 'local']) {
      const found = await facts({}, REPLICA_SET, { ...TARGET, database });
      expect(found.editRefusal).toContain(`"${database}"`);
      expect(found.insertRefusal).toContain(`"${database}"`);
    }
    const admin = await facts({}, REPLICA_SET, { ...TARGET, database: 'admin' });
    expect(admin.editRefusal).toBeUndefined();
  });

  it('says what still takes new documents', async () => {
    const listed = (entry: object) => async () => [{ name: 'orders', idIndex: {}, ...entry }];
    const series = listed({ type: 'timeseries', options: {} });
    const capped = listed({ type: 'collection', options: { capped: true } });
    for (const list of [series, capped]) {
      const found = await facts({ list }, REPLICA_SET);
      expect(found.editRefusal).toBeDefined();
      expect(found.insertRefusal).toBeUndefined();
      const onSecondary = await facts({ list }, { ...REPLICA_SET, isDirectSecondary: true });
      expect(onSecondary.insertRefusal).toContain('secondary');
    }
  });

  it('cannot be edited on a secondary', async () => {
    const found = await facts({}, { ...REPLICA_SET, isDirectSecondary: true });
    expect(found.editRefusal).toContain('secondary');
  });
});
