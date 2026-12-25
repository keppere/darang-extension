import { Binary, MongoServerError, type Document, type MongoClient } from 'mongodb';
import { describe, expect, it } from 'vitest';
import type { ShardedTopology } from '@ext/dialect-mongodb/shared/topologyOps';
import type { MongoAdapter } from './MongoAdapter';
import type { MongoRun } from './mongoRuns';
import { mongoTopologyOps } from './ops.topology';

// What the lab, which runs one version of a small cluster, cannot show: the chunks of a server before 5.0, long lists,
// and refusals other than a missing privilege.

interface FakeCluster {
  readonly commands: Readonly<Record<string, Document | Error>>;
  readonly collections: Readonly<Record<string, readonly Document[]>>;
  /** The groups an aggregation gives, by collection. */
  readonly groups?: Readonly<Record<string, readonly Document[]>>;
}

/** An adapter on a client that answers from memory, with what it was asked. */
function fakeAdapter({ commands, collections, groups = {} }: FakeCluster) {
  const pipelines: Record<string, Document[]> = {};
  const limits: number[] = [];
  const collection = (name: string) => {
    const documents = collections[name] ?? [];
    let limit = documents.length;
    const cursor = {
      sort: () => cursor,
      limit: (count: number) => {
        limits.push(count);
        limit = count;
        return cursor;
      },
      toArray: async () => documents.slice(0, limit)
    };
    return {
      find: () => cursor,
      findOne: async () => documents[0] ?? null,
      countDocuments: async () => documents.length,
      aggregate: (pipeline: Document[]) => {
        pipelines[name] = pipeline;
        return { toArray: async () => groups[name] ?? [] };
      }
    };
  };
  const command = async (sent: Document) => {
    expect(sent).toMatchObject({ comment: 'c', maxTimeMS: 5_000 });
    const answer = commands[Object.keys(sent)[0]];
    if (answer instanceof Error || !answer) throw answer ?? new Error('Not expected');
    return answer;
  };
  const client = { db: () => ({ collection, command }) } as unknown as MongoClient;
  const run = {
    options: () => ({ session: {}, comment: 'c', maxTimeMS: 5_000 })
  } as unknown as MongoRun;
  const adapter = {
    connectedTo: { version: '4.4.29', address: 'r:1' },
    runStoppable: (work: (client: MongoClient, run: MongoRun) => Promise<unknown>) =>
      work(client, run)
  } as unknown as MongoAdapter;
  return { adapter, pipelines, limits };
}

const HELLO = { msg: 'isdbgrid', localTime: new Date() };
const SHARDS = { shards: [{ _id: 's1', host: 's1/a:1' }] };
const BALANCER = { mode: 'full', inBalancerRound: false };
const COMMANDS = { hello: HELLO, listShards: SHARDS, balancerStatus: BALANCER };
const serverError = (codeName: string, code: number) =>
  new MongoServerError({ message: 'refused by secret-host:27017', code, codeName });

async function shardedOf(adapter: MongoAdapter): Promise<ShardedTopology> {
  const signal = new AbortController().signal;
  const topology = await mongoTopologyOps['mongo.topology'].run(adapter, {}, { signal });
  if (topology.kind !== 'sharded') throw new Error(topology.kind);
  return topology;
}

describe('chunks', () => {
  const uuid = new Binary(Buffer.alloc(16, 7), 4);
  const entry = { _id: 'shop.orders', uuid, key: [{ k: 'n', v: 1 }] };
  const chunksOf = ({ collections }: ShardedTopology) =>
    collections.kind === 'read' ? collections.value.items.map(({ chunks }) => chunks) : undefined;

  it('are found by the name of the collection before 5.0, although it has a uuid too', async () => {
    const { adapter, pipelines } = fakeAdapter({
      commands: COMMANDS,
      collections: { collections: [entry], chunks: [{ ns: 'shop.orders', shard: 's1' }] },
      groups: { chunks: [{ _id: { collection: 'shop.orders', shard: 's1' }, count: 4 }] }
    });
    expect(chunksOf(await shardedOf(adapter))).toEqual([[{ shard: 's1', count: 4 }]]);
    expect(pipelines.chunks[0]).toEqual({ $match: { ns: { $in: ['shop.orders'] } } });
  });

  it('are found by its uuid since 5.0', async () => {
    const same = new Binary(Buffer.alloc(16, 7), 4);
    const { adapter, pipelines } = fakeAdapter({
      commands: COMMANDS,
      collections: { collections: [entry], chunks: [{ uuid, shard: 's1' }] },
      groups: { chunks: [{ _id: { collection: same, shard: 's1' }, count: 4 }] }
    });
    expect(chunksOf(await shardedOf(adapter))).toEqual([[{ shard: 's1', count: 4 }]]);
    expect(pipelines.chunks[0]).toEqual({ $match: { uuid: { $in: [uuid] } } });
  });
});

it('reads no more of a long list than it shows, and counts the rest on the server', async () => {
  const databases = Array.from({ length: 2_500 }, (_, n) => ({ _id: `db${n}`, primary: 's1' }));
  const { adapter, limits } = fakeAdapter({ commands: COMMANDS, collections: { databases } });
  const { databases: part } = await shardedOf(adapter);
  if (part.kind !== 'read') throw new Error(part.problem);
  expect(part.value.items).toHaveLength(100);
  expect(part.value.total).toBe(2_500);
  expect(Math.max(...limits)).toBe(101);
});

describe('refusals', () => {
  it('leave out one part, without the words of the server', async () => {
    const { adapter } = fakeAdapter({
      commands: {
        ...COMMANDS,
        listShards: serverError('Unauthorized', 13),
        balancerStatus: serverError('AtlasError', 8000)
      },
      collections: { shards: SHARDS.shards, settings: [{ _id: 'balancer', stopped: true }] }
    });
    const topology = await shardedOf(adapter);
    // Both are known from the `config` database too.
    expect(topology.shards).toMatchObject({ kind: 'read', value: [{ name: 's1' }] });
    expect(topology.balancer).toEqual({ kind: 'read', value: { isOn: false } });
    expect(JSON.stringify(topology)).not.toContain('secret-host');
  });

  it('name no host when nothing could be read', async () => {
    const { adapter } = fakeAdapter({
      commands: { hello: serverError('ShutdownInProgress', 91) },
      collections: {}
    });
    await expect(shardedOf(adapter)).rejects.toThrow(/^The server did not answer \(91\)\.$/);
  });
});
