import type { Document, MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  MongoTopology,
  ReplicaSetTopology,
  ShardedTopology,
  TopologyPart
} from '@ext/dialect-mongodb/shared/topologyOps';
import type { MongoAdapter } from './MongoAdapter';
import { mongoTopologyOps } from './ops.topology';
import {
  connectToLab,
  hasShardedLab,
  insertNumbered,
  isFullLab,
  isLabUp,
  LAB_DATABASE,
  labClient,
  REPLICA_SET,
  SHARDED,
  shardCollection,
  TOPOLOGIES
} from './testing/mongoLab';

const [SOLO, SECONDARY] = [27117, 27119];
const PREFIX = `m13_${process.pid}`;
const HASHED = `${PREFIX}_hashed`;
const RANGED = `${PREFIX}_ranged`;
const never = new AbortController().signal;

const topologyOf = (adapter: MongoAdapter, signal = never) =>
  mongoTopologyOps['mongo.topology'].run(adapter, {}, { signal });
const dataOf = (adapter: MongoAdapter, ...collections: string[]) =>
  mongoTopologyOps['mongo.shardData'].run(
    adapter,
    { collections: collections.map(collection => ({ database: LAB_DATABASE, collection })) },
    { signal: never }
  );

/** The lab's logins share a password, and so do the users made here. */
async function as<T>(port: number, user: string, work: (adapter: MongoAdapter) => Promise<T>) {
  const adapter = await connectToLab(port, { user });
  try {
    return await work(adapter);
  } finally {
    await adapter.disconnect();
  }
}

function assertKind<K extends MongoTopology['kind']>(
  topology: MongoTopology,
  kind: K
): asserts topology is Extract<MongoTopology, { kind: K }> {
  expect(topology.kind).toBe(kind);
}

function read<T>(part: TopologyPart<T>): T {
  if (part.kind === 'refused') throw new Error(part.problem);
  return part.value;
}

async function replicaSetAs(user: string, port = REPLICA_SET): Promise<ReplicaSetTopology> {
  const topology = await as(port, user, topologyOf);
  assertKind(topology, 'replicaSet');
  return topology;
}

async function shardedAs(user: string): Promise<ShardedTopology> {
  const topology = await as(SHARDED, user, topologyOf);
  assertKind(topology, 'sharded');
  return topology;
}

async function createUser(root: MongoClient, name: string, roles: Document[]): Promise<void> {
  await root.db('admin').command({ createUser: name, pwd: '123456', roles });
}

describe.runIf(isFullLab)('the topology of a standalone server', () => {
  it('says what it is, to any user', async () => {
    expect(await as(SOLO, 'app', topologyOf)).toEqual({
      kind: 'standalone',
      version: expect.stringMatching(/^\d+\.\d+/) as string,
      host: 'localhost:27117'
    });
  });
});

describe.skipIf(!isLabUp)('the topology of a replica set', () => {
  it.runIf(isFullLab)('has each member with its state, settings and lag', async () => {
    const { name, members, hasPrimary, election, oplog, ...rest } = await replicaSetAs('root');
    expect(name).toBe('rs0');
    expect(hasPrimary).toBe(true);
    expect(rest.statusProblem).toBeUndefined();
    expect(rest.configProblem).toBeUndefined();
    const [primary, secondary] = members;
    expect(members).toHaveLength(2);
    expect(primary).toEqual({
      host: 'localhost:27118',
      state: 'PRIMARY',
      isReachable: true,
      isSelf: true,
      isHidden: false,
      priority: 2,
      votes: 1,
      uptimeSecs: expect.any(Number) as number
    });
    expect(secondary).toEqual({
      host: 'localhost:27119',
      state: 'SECONDARY',
      isReachable: true,
      isSelf: false,
      isHidden: false,
      priority: 0,
      votes: 1,
      uptimeSecs: expect.any(Number) as number,
      syncSource: 'localhost:27118',
      lagSecs: expect.any(Number) as number
    });
    expect(election?.atMs).toBeGreaterThan(Date.UTC(2020));
    expect(election?.reason).toEqual(expect.any(String));
    const window = read(oplog);
    expect(window?.lastMs).toBeGreaterThanOrEqual(window?.firstMs ?? Infinity);
    // The oplog may grow a little past its size before the server cuts it.
    expect(window?.maxBytes).toBeGreaterThan(0);
    expect(window?.usedBytes).toBeGreaterThan(0);
  });

  it.runIf(isFullLab)(
    'is the same seen from a secondary, which does not know why the primary was elected',
    async () => {
      const { members, election } = await replicaSetAs('root', SECONDARY);
      expect(members.map(({ state, isSelf }) => [state, isSelf])).toEqual([
        ['PRIMARY', false],
        ['SECONDARY', true]
      ]);
      expect(election).toEqual({ atMs: expect.any(Number) as number });
    }
  );

  it.runIf(isFullLab)(
    'names what a user without clusterMonitor cannot see, and shows the members they may know',
    async () => {
      const topology = await replicaSetAs('app');
      expect(topology.members).toEqual([
        {
          host: 'localhost:27118',
          state: 'PRIMARY',
          isReachable: true,
          isSelf: true,
          isHidden: false
        },
        { host: 'localhost:27119', isReachable: true, isSelf: false, isHidden: false }
      ]);
      expect(topology.statusProblem).toContain('no access to replSetGetStatus');
      expect(topology.configProblem).toContain('"clusterMonitor"');
      expect(topology.oplog).toEqual({
        kind: 'refused',
        problem: 'Your user has no access to the oplog. It needs the role "clusterMonitor".'
      });
    }
  );

  it('is complete for a user with clusterMonitor and nothing else', async () => {
    const root = await labClient(REPLICA_SET, 'root');
    const user = `${PREFIX}_monitor`;
    try {
      await createUser(root, user, [{ role: 'clusterMonitor', db: 'admin' }]);
      const topology = await replicaSetAs(user);
      expect(topology.statusProblem).toBeUndefined();
      expect(topology.configProblem).toBeUndefined();
      expect(read(topology.oplog)).toBeDefined();
    } finally {
      await root.db('admin').removeUser(user);
      await root.close();
    }
  });
});

describe.runIf(hasShardedLab)('the topology of a sharded cluster', () => {
  let root: MongoClient;
  const users = {
    monitor: `${PREFIX}_monitor`,
    config: `${PREFIX}_config`
  };

  beforeAll(async () => {
    root = await labClient(SHARDED, 'root');
    await createUser(root, users.monitor, [{ role: 'clusterMonitor', db: 'admin' }]);
    await createUser(root, users.config, [{ role: 'read', db: 'config' }]);
    await shardCollection(root, HASHED, { _id: 'hashed' });
    // A `Map`, since an object would put the field `0` first.
    const key = new Map(['region', '0'].map(field => [field, 1])) as unknown as Document;
    await shardCollection(root, RANGED, key);
    await insertNumbered(root.db(LAB_DATABASE).collection(HASHED), 500);
  }, 60_000);

  afterAll(async () => {
    if (!root) return;
    for (const name of [HASHED, RANGED]) await root.db(LAB_DATABASE).dropCollection(name);
    for (const user of Object.values(users)) await root.db('admin').removeUser(user);
    await root.close();
  });

  it.each(['root', 'monitor', 'config'] as const)('is complete for %s', async who => {
    const topology = await shardedAs(who === 'root' ? 'root' : users[who]);
    const routers = read(topology.routers);
    expect(routers.items[0]).toMatchObject({ isAlive: true, version: topology.version });
    expect(routers.items[0].host).toMatch(new RegExp(`:${SHARDED}$`));
    expect(read(topology.shards)).toEqual([
      { name: 's1', replicaSet: 's1', hosts: ['localhost:27202'], zones: [], isDraining: false },
      { name: 's2', replicaSet: 's2', hosts: ['localhost:27203'], zones: [], isDraining: false }
    ]);
    const balancer = read(topology.balancer);
    expect(balancer.isOn).toBe(true);
    if (who !== 'config') expect(balancer.isRunning).toEqual(expect.any(Boolean));

    const { items, chunksProblem } = read(topology.collections);
    expect(chunksProblem).toBeUndefined();
    expect(items.some(({ database }) => database === 'config')).toBe(false);
    const hashed = items.find(({ collection }) => collection === HASHED);
    expect(hashed).toMatchObject({
      database: LAB_DATABASE,
      key: [{ field: '_id', direction: 'hashed' }],
      isUnique: false,
      isTimeSeries: false,
      isBalancingOff: false
    });
    expect(hashed?.chunks?.map(({ shard }) => shard).sort()).toEqual(['s1', 's2']);
    // The order of a key's fields is part of it, also for a field that looks like a number.
    expect(items.find(({ collection }) => collection === RANGED)?.key).toEqual([
      { field: 'region', direction: '1' },
      { field: '0', direction: '1' }
    ]);
    const lab = read(topology.databases).items.find(({ name }) => name === LAB_DATABASE);
    expect(lab?.primaryShard).toMatch(/^s[12]$/);
    expect(read(topology.zones).isCut).toBe(false);
  });

  it('counts the chunks as the cluster itself does', async () => {
    const config = root.db('config');
    const entry = await config
      .collection<Document & { _id: string }>('collections')
      .findOne({ _id: `${LAB_DATABASE}.${HASHED}` });
    const expected = await config.collection('chunks').countDocuments({ uuid: entry?.uuid });
    const { items } = read((await shardedAs('root')).collections);
    const chunks = items.find(({ collection }) => collection === HASHED)?.chunks ?? [];
    expect(chunks.reduce((sum, { count }) => sum + count, 0)).toBe(expected);
  });

  it('names the privilege for each part a user cannot see', async () => {
    const topology = await shardedAs('other');
    const { routers, shards, balancer, collections, zones, databases } = topology;
    for (const part of [routers, shards, balancer, collections, zones, databases]) {
      expect(part).toMatchObject({
        kind: 'refused',
        problem: expect.stringMatching(/no access to .* the role "clusterMonitor"/) as string
      });
    }
    expect(topology.version).toMatch(/^\d/);
  });

  it('measures the data on each shard, also for a user who may only read the collection', async () => {
    const [measured, missing] = (
      await as(SHARDED, 'app', adapter => dataOf(adapter, HASHED, `${PREFIX}_missing`))
    ).collections;
    const shards = read(measured);
    expect(shards.map(({ shard }) => shard).sort()).toEqual(['s1', 's2']);
    expect(shards.every(({ dataBytes }) => dataBytes > 0)).toBe(true);
    expect(missing.kind === 'refused' || missing.value.length === 0).toBe(true);
  });

  it('says why data cannot be measured', async () => {
    const { collections } = await as(SHARDED, users.config, adapter => dataOf(adapter, HASHED));
    expect(collections[0]).toMatchObject({
      kind: 'refused',
      problem: expect.stringContaining('"read" on its database') as string
    });
  });
});

describe.skipIf(!isLabUp)('failures of the whole tab', () => {
  it('can be stopped', async () => {
    const stop = new AbortController();
    stop.abort();
    await expect(
      as(TOPOLOGIES[0][1], 'root', adapter => topologyOf(adapter, stop.signal))
    ).rejects.toThrow('Stopped.');
  });

  it('name no host once the connection is closed', async () => {
    const adapter = await connectToLab(TOPOLOGIES[0][1]);
    await adapter.disconnect();
    await expect(topologyOf(adapter)).rejects.toMatchObject({ code: 'MONGO_NOT_CONNECTED' });
  });
});
