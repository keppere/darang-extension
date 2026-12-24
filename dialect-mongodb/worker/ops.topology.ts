// ──────────────────────────────────────────────
// ops.topology.ts: asks the server how it is set up: a replica set's members, a cluster's routers, shards and spread.
//
// Only reads, each with a time limit of its own. The server counts and groups, and no list is read past its limit: a
// cluster can have hundreds of thousands of chunks. A read that is refused leaves out its part only.
// ──────────────────────────────────────────────

import {
  MongoServerError,
  ReadPreference,
  type Binary,
  type Collection,
  type Document,
  type Filter,
  type MongoClient
} from 'mongodb';
import type { DialectWorkerOps } from '@host/worker/dialect';
import type { MongoCollectionTarget } from '@ext/dialect-mongodb/shared/ops';
import {
  partProblem,
  readBalancer,
  readClusterDatabase,
  readOplogWindow,
  readReplicaSet,
  readRouter,
  readShard,
  readShardData,
  readShardedCollection,
  readZones,
  TOPOLOGY_LIST_MAX,
  withChunks,
  withoutHosts,
  type ChunkCount,
  type ClusterShard,
  type CutList,
  type MongoShardDataResult,
  type MongoTopology,
  type OplogWindow,
  type ReplicaSetTopology,
  type ShardData,
  type ShardedCollections,
  type ShardedTopology,
  type TopologyPart
} from '@ext/dialect-mongodb/shared/topologyOps';
import type { MongoAdapter } from './MongoAdapter';
import type { MongoRun, MongoRunCallOptions } from './mongoRuns';

/** For each read. The tab may ask again every few seconds. */
const READ_LIMIT_MS = 5_000;

/** A set without a primary is when this tab is needed most. */
const readPreference = ReadPreference.primaryPreferred;

const MONITOR = 'the role "clusterMonitor"';
const MONITOR_OR_READ_CONFIG = `${MONITOR}, or "read" on the database "config"`;

/** Documents of the `config` database have text ids. */
interface ConfigDocument extends Document {
  _id: string;
}

class TopologyReader {
  constructor(
    private readonly client: MongoClient,
    private readonly run: MongoRun
  ) {}

  options(): MongoRunCallOptions {
    return this.run.options();
  }

  /** The driver puts neither the comment nor the time limit into a plain command. */
  command(command: Document): Promise<Document> {
    const { session, comment, maxTimeMS } = this.run.options();
    return this.client
      .db('admin')
      .command({ ...command, comment, maxTimeMS }, { session, readPreference });
  }

  config(name: string): Collection<ConfigDocument> {
    return this.client.db('config').collection<ConfigDocument>(name, { readPreference });
  }

  find(name: string, filter: Filter<ConfigDocument>, projection: Document, sort: Document) {
    return this.config(name)
      .find(filter, { ...this.run.options(), projection })
      .sort(sort)
      .limit(TOPOLOGY_LIST_MAX + 1)
      .toArray();
  }

  aggregate(name: string, pipeline: Document[]): Promise<Document[]> {
    return this.config(name).aggregate(pipeline, this.run.options()).toArray();
  }

  /** The first entries of a list, counted on the server only when it is longer. */
  async list<T>(
    name: string,
    read: (document: Document) => T,
    {
      filter = {},
      projection = {},
      sort = { _id: 1 }
    }: { filter?: Filter<ConfigDocument>; projection?: Document; sort?: Document } = {}
  ): Promise<{ list: CutList<T>; documents: Document[] }> {
    const found = await this.find(name, filter, projection, sort);
    const documents = found.slice(0, TOPOLOGY_LIST_MAX);
    const total =
      found.length > documents.length
        ? await this.config(name).countDocuments(filter, this.run.options())
        : found.length;
    return { list: { items: documents.map(read), total }, documents };
  }

  oplog(): Promise<TopologyPart<OplogWindow | undefined>> {
    const oplog = this.client.db('local').collection('oplog.rs', { readPreference });
    const end = (direction: 1 | -1) =>
      oplog.findOne(
        {},
        { ...this.run.options(), sort: { $natural: direction }, projection: { wall: 1 } }
      );
    return this.part('the oplog', MONITOR, async () => {
      const [first, last] = [await end(1), await end(-1)];
      const [stats] = await oplog
        .aggregate(
          [
            { $collStats: { storageStats: {} } },
            { $project: { 'storageStats.size': 1, 'storageStats.maxSize': 1 } }
          ],
          this.run.options()
        )
        .toArray();
      return readOplogWindow(first, last, stats);
    });
  }

  shardData({ database, collection }: MongoCollectionTarget): Promise<TopologyPart<ShardData[]>> {
    const what = `the size of ${database}.${collection}`;
    return this.part(what, `${MONITOR}, or "read" on its database`, async () => {
      const stats = await this.client
        .db(database)
        .collection(collection, { readPreference })
        .aggregate(
          [
            { $collStats: { storageStats: {} } },
            { $project: { shard: 1, 'storageStats.size': 1 } }
          ],
          this.run.options()
        )
        .toArray();
      return readShardData(stats);
    });
  }

  /** A server's refusal is an answer. A lost connection is not, and neither is a Stop. */
  async part<T>(what: string, needs: string, read: () => Promise<T>): Promise<TopologyPart<T>> {
    try {
      return { kind: 'read', value: await read() };
    } catch (err) {
      if (!(err instanceof MongoServerError)) throw err;
      // Throws when the run was stopped, which the server reports as an error of the read.
      this.run.options();
      return { kind: 'refused', problem: partProblem(err.codeName, what, needs) };
    }
  }
}

async function readReplicaSetTopology(
  reader: TopologyReader,
  version: string,
  hello: Document
): Promise<ReplicaSetTopology> {
  const status = await reader.part('replSetGetStatus', MONITOR, () =>
    reader.command({ replSetGetStatus: 1 })
  );
  const config = await reader.part('replSetGetConfig', MONITOR, () =>
    reader.command({ replSetGetConfig: 1 })
  );
  const oplog = await reader.oplog();
  return readReplicaSet({ version, hello, status, config, oplog });
}

/** Who may not run `listShards` may still be allowed to read the same entries. */
async function readShards(reader: TopologyReader): Promise<TopologyPart<ClusterShard[]>> {
  const listed = await reader.part('listShards', MONITOR_OR_READ_CONFIG, async () => {
    const { shards } = await reader.command({ listShards: 1 });
    return (shards as Document[]).map(readShard);
  });
  if (listed.kind === 'read') return listed;
  const stored = await reader.part('config.shards', MONITOR_OR_READ_CONFIG, () =>
    reader.config('shards').find({}, reader.options()).sort({ _id: 1 }).toArray()
  );
  return stored.kind === 'read' ? { kind: 'read', value: stored.value.map(readShard) } : listed;
}

async function readBalancerPart(reader: TopologyReader): Promise<ShardedTopology['balancer']> {
  const status = await reader.part('balancerStatus', MONITOR_OR_READ_CONFIG, () =>
    reader.command({ balancerStatus: 1 })
  );
  const settings = await reader.part('config.settings', MONITOR_OR_READ_CONFIG, () =>
    reader.config('settings').findOne({ _id: 'balancer' }, reader.options())
  );
  if (status.kind === 'refused' && settings.kind === 'refused') return status;
  const value = readBalancer(
    status.kind === 'read' ? status.value : undefined,
    settings.kind === 'read' ? settings.value : undefined
  );
  return { kind: 'read', value };
}

/** Without the server's own collections, dropped ones (kept until 5.0) and unsharded ones that were moved (from 8.0). */
const SHARDED_COLLECTIONS: Filter<ConfigDocument> = {
  _id: { $not: /^config\./ },
  dropped: { $ne: true },
  unsplittable: { $ne: true }
};

async function readCollections(reader: TopologyReader): Promise<TopologyPart<ShardedCollections>> {
  return reader.part('config.collections', MONITOR_OR_READ_CONFIG, async () => {
    const { list, documents } = await reader.list('collections', readShardedCollection, {
      filter: SHARDED_COLLECTIONS,
      projection: {
        key: { $objectToArray: '$key' },
        uuid: 1,
        unique: 1,
        noBalance: 1,
        'timeseriesFields.timeField': 1
      }
    });
    const chunks = await reader.part('config.chunks', MONITOR_OR_READ_CONFIG, () =>
      countChunks(reader, documents)
    );
    if (chunks.kind === 'refused') return { ...list, chunksProblem: chunks.problem };
    return { ...list, items: withChunks(list.items, chunks.value) };
  });
}

const uuidText = (value: unknown) => (value as Binary | undefined)?.toString('hex');

/** A chunk names its collection by `ns` up to 4.4 and by `uuid` since 5.0, once the cluster was upgraded to that. */
async function countChunks(
  reader: TopologyReader,
  collections: readonly Document[]
): Promise<ChunkCount[]> {
  if (collections.length === 0) return [];
  const sample = await reader.config('chunks').findOne({}, reader.options());
  const field = typeof sample?.ns === 'string' ? 'ns' : 'uuid';
  const ids = collections.map(({ _id, uuid }): unknown => (field === 'ns' ? _id : uuid));
  const textOf = (id: unknown) => (field === 'ns' ? String(id) : uuidText(id));
  const indexes = new Map(ids.map((id, index) => [textOf(id), index]));
  const groups = await reader.aggregate('chunks', [
    { $match: { [field]: { $in: ids } } },
    { $group: { _id: { collection: `$${field}`, shard: '$shard' }, count: { $sum: 1 } } }
  ]);
  return groups.flatMap(({ _id, count }) => {
    const { collection, shard } = _id as { collection: unknown; shard: unknown };
    const index = indexes.get(textOf(collection));
    return index === undefined ? [] : [{ index, shard: String(shard), count: Number(count) }];
  });
}

async function readShardedTopology(
  reader: TopologyReader,
  version: string,
  hello: Document
): Promise<ShardedTopology> {
  // The server's clock, which its routers report with.
  const nowMs = hello.localTime instanceof Date ? hello.localTime.getTime() : Date.now();
  const routers = await reader.part('config.mongos', MONITOR_OR_READ_CONFIG, async () => {
    const read = (router: Document) => readRouter(router, nowMs);
    return (await reader.list('mongos', read, { sort: { ping: -1 } })).list;
  });
  const shards = await readShards(reader);
  const balancer = await readBalancerPart(reader);
  const collections = await readCollections(reader);
  const zones = await reader.part('config.tags', MONITOR_OR_READ_CONFIG, async () => {
    const groups = await reader.aggregate('tags', [
      { $group: { _id: { ns: '$ns', tag: '$tag' }, count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
      { $limit: TOPOLOGY_LIST_MAX + 1 }
    ]);
    return readZones(groups, shards.kind === 'read' ? shards.value : []);
  });
  const databases = await reader.part(
    'config.databases',
    MONITOR_OR_READ_CONFIG,
    async () =>
      (await reader.list('databases', readClusterDatabase, { projection: { primary: 1 } })).list
  );
  return { kind: 'sharded', version, routers, shards, balancer, collections, zones, databases };
}

/** Runs it with a reader. What fails as a whole is logged on its way to the window, so it must name no host. */
async function readStoppable<T>(
  adapter: MongoAdapter,
  signal: AbortSignal,
  read: (reader: TopologyReader) => Promise<T>
): Promise<T> {
  try {
    return await adapter.runStoppable((client, run) => read(new TopologyReader(client, run)), {
      signal,
      maxTimeMs: READ_LIMIT_MS
    });
  } catch (err) {
    throw withoutHosts(err);
  }
}

function readTopology(adapter: MongoAdapter, signal: AbortSignal): Promise<MongoTopology> {
  const { version, address } = adapter.connectedTo;
  return readStoppable(adapter, signal, async (reader): Promise<MongoTopology> => {
    const hello = await reader.command({ hello: 1 });
    if (hello.msg === 'isdbgrid') return readShardedTopology(reader, version, hello);
    if (hello.setName) return readReplicaSetTopology(reader, version, hello);
    return { kind: 'standalone', version, host: address };
  });
}

function readData(
  adapter: MongoAdapter,
  collections: readonly MongoCollectionTarget[],
  signal: AbortSignal
): Promise<MongoShardDataResult> {
  return readStoppable(adapter, signal, async reader => {
    const parts: TopologyPart<ShardData[]>[] = [];
    for (const target of collections) parts.push(await reader.shardData(target));
    return { collections: parts };
  });
}

export const mongoTopologyOps = {
  'mongo.topology': {
    writes: false,
    run: (adapter, _req, { signal }) => readTopology(adapter, signal)
  },
  'mongo.shardData': {
    writes: false,
    run: (adapter, { collections }, { signal }) => readData(adapter, collections, signal)
  }
} satisfies DialectWorkerOps<MongoAdapter>;
