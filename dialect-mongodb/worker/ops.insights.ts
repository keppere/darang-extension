// ──────────────────────────────────────────────
// ops.insights.ts: the server's state, sizes and index use for the Insights tab, and running operations, slow ones and the
// log for the Logs & Queries tab.
//
// A read that is refused leaves out its part only. Stopping an operation and setting the profiler change the server, so
// they are `writes: true`. What the window may stop is judged here again: its list can be old.
// ──────────────────────────────────────────────

import { MongoServerError, type Document, type MongoClient } from 'mongodb';
import type { DialectWorkerOps } from '@host/worker/dialect';
import {
  CLUSTER_MONITOR,
  INSIGHTS_COLLECTIONS_MAX,
  listOperations,
  readCollectionSize,
  readDatabaseTotals,
  readIndexUses,
  readProfilerStatus,
  readServerLog,
  readServerSample,
  SLOW_OPERATIONS_MAX,
  type CollectionSize,
  type IndexUse,
  type MongoDatabaseInsights,
  type MongoKillOpResult,
  type MongoOperationsResult,
  type MongoServerLogRequest,
  type MongoServerLogResult,
  type MongoSetProfilingRequest,
  type MongoSetProfilingResult,
  type MongoSlowOperationsRequest,
  type MongoSlowOperationsResult,
  type ServerSample
} from '@ext/dialect-mongodb/shared/insightsOps';
import { mongoError } from '@ext/dialect-mongodb/shared/mongoErrors';
import {
  readOperation,
  readSlowOperation,
  type OperationsContext,
  type ServerOperation
} from '@ext/dialect-mongodb/shared/serverOperations';
import { type CutList, type TopologyPart } from '@ext/dialect-mongodb/shared/topologyOps';
import type { MongoAdapter } from './MongoAdapter';
import { RAW_READ, replyDocument } from './mongoReplies';
import { readPreference, readServer, ServerReader } from './serverReader';

const READ_ONLY = 'This connection is read-only.';
const SEES_OPERATIONS = `${CLUSTER_MONITOR}, or another with the privilege "inprog"`;
const STOPS_OPERATIONS = 'the role "hostManager", or another with the privilege "killop"';
const SEES_PROFILE = `the role "dbAdmin" on this database, or ${CLUSTER_MONITOR}`;
const SETS_PROFILER = 'the role "dbAdmin" on this database';

/** Large parts of `serverStatus` that nothing here shows. Without `metrics`, the server leaves out `mem` too. */
const LEFT_OUT_OF_STATUS = {
  locks: 0,
  tcmalloc: 0,
  opLatencies: 0,
  transactions: 0,
  shardingStatistics: 0
};

const NAMESPACE_NOT_FOUND = 26;

class InsightsReader extends ServerReader {
  sample(): Promise<TopologyPart<ServerSample>> {
    return this.part('serverStatus', CLUSTER_MONITOR, async () =>
      readServerSample(await this.command({ serverStatus: 1, ...LEFT_OUT_OF_STATUS }))
    );
  }

  /** The name of the replica set member that answers. A router and a standalone server do not say theirs. */
  async member(): Promise<string | undefined> {
    const { me } = await this.command({ hello: 1 });
    return typeof me === 'string' ? me : undefined;
  }

  aggregate(database: string, collection: string, pipeline: Document[]): Promise<Document[]> {
    return this.client
      .db(database)
      .collection(collection, { readPreference })
      .aggregate(pipeline, this.options())
      .toArray();
  }

  /** Those a user may see, by name. A view stores nothing, a time series is a collection. */
  async namesOf(database: string, types: readonly string[]): Promise<string[]> {
    const listed = await this.client
      .db(database)
      .listCollections(
        { type: { $in: [...types] } },
        { ...this.options(), nameOnly: true, authorizedCollections: true, readPreference }
      )
      .toArray();
    return listed
      .map(({ name }) => name)
      .filter(name => !name.startsWith('system.'))
      .sort((a, b) => (a < b ? -1 : 1));
  }

  /** Undefined when the collection is gone by now. */
  async sizeOf(database: string, collection: string): Promise<CollectionSize | undefined> {
    try {
      const answers = await this.aggregate(database, collection, [
        { $collStats: { storageStats: {} } },
        {
          $project: {
            'storageStats.count': 1,
            'storageStats.size': 1,
            'storageStats.storageSize': 1,
            'storageStats.totalIndexSize': 1,
            'storageStats.indexSizes': 1
          }
        }
      ]);
      return readCollectionSize(collection, answers);
    } catch (err) {
      if (err instanceof MongoServerError && err.code === NAMESPACE_NOT_FOUND) return undefined;
      throw err;
    }
  }

  async indexUses(database: string, collections: readonly string[]): Promise<IndexUse[]> {
    const uses: IndexUse[] = [];
    for (const collection of collections) {
      const answers = await this.aggregate(database, collection, [
        { $indexStats: {} },
        // As a list: in an object, a field called `0` would lose its place.
        { $set: { key: { $objectToArray: '$key' } } }
      ]);
      uses.push(...readIndexUses(collection, answers));
    }
    return uses;
  }

  /** Everybody's operations, or only this user's where the server does not show the others. */
  async operations(
    context: OperationsContext,
    match: Document = {}
  ): Promise<{ operations: TopologyPart<ServerOperation[]>; ownOnlyReason?: string }> {
    const all = await this.part("other users' operations", SEES_OPERATIONS, () =>
      this.currentOp({ allUsers: true }, match, context)
    );
    if (all.kind === 'read') return { operations: all };
    // Without `localOps` a router asks for the same privilege again.
    const own = await this.part('the running operations', SEES_OPERATIONS, () =>
      this.currentOp({ allUsers: false, localOps: true }, match, context)
    );
    return { operations: own, ...(own.kind === 'read' && { ownOnlyReason: all.problem }) };
  }

  private async currentOp(
    which: Document,
    match: Document,
    context: OperationsContext
  ): Promise<ServerOperation[]> {
    const options = this.options();
    const { comment } = options;
    const found = await this.client
      .db('admin')
      .aggregate(
        [
          { $currentOp: { ...which, idleSessions: false } },
          {
            $match: {
              type: 'op',
              'command.comment': { $ne: comment },
              'cursor.originatingCommand.comment': { $ne: comment },
              ...match
            }
          },
          { $project: { locks: 0, lockStats: 0, flowControlStats: 0 } }
        ],
        { ...options, ...RAW_READ, readPreference }
      )
      .toArray();
    return found.map(document => readOperation(replyDocument(document), context));
  }
}

const readInsights = <T>(
  adapter: MongoAdapter,
  signal: AbortSignal,
  read: (reader: InsightsReader, client: MongoClient) => Promise<T>
) => readServer(adapter, signal, (client, run) => read(new InsightsReader(client, run), client));

// ── Insights ──

async function readSizes(
  reader: InsightsReader,
  database: string,
  names: readonly string[]
): Promise<CutList<CollectionSize>> {
  const items: CollectionSize[] = [];
  for (const name of names.slice(0, INSIGHTS_COLLECTIONS_MAX)) {
    const size = await reader.sizeOf(database, name);
    if (size) items.push(size);
  }
  return { items, total: Math.max(items.length, names.length) };
}

function readDatabase(
  adapter: MongoAdapter,
  database: string,
  signal: AbortSignal
): Promise<MongoDatabaseInsights> {
  const { isSharded, hasTransactions } = adapter.server;
  return readInsights(adapter, signal, async reader => {
    const needsRead = `the role "read" on this database, or ${CLUSTER_MONITOR}`;
    const size = await reader.part('the size of this database', needsRead, async () =>
      readDatabaseTotals(await reader.command({ dbStats: 1 }, database))
    );
    const names = await reader.part('the collections of this database', needsRead, () =>
      reader.namesOf(database, ['collection', 'timeseries'])
    );
    const views = await reader.part('the views of this database', needsRead, () =>
      reader.namesOf(database, ['view'])
    );
    const kind = isSharded ? 'sharded' : hasTransactions ? 'replicaSet' : 'standalone';
    // The server's own figures count `system.views`, and a time series as a view.
    const totals: typeof size =
      size.kind === 'read' && names.kind === 'read' && views.kind === 'read'
        ? {
            kind: 'read',
            value: { ...size.value, collections: names.value.length, views: views.value.length }
          }
        : size;
    if (names.kind === 'refused') return { kind, totals, collections: names, indexes: names };
    const collections = await reader.part('the size of the collections', needsRead, () =>
      readSizes(reader, database, names.value)
    );
    const measured = names.value.slice(0, INSIGHTS_COLLECTIONS_MAX);
    const indexes = await reader.part(
      'the use of indexes ($indexStats)',
      `${CLUSTER_MONITOR}, or "dbAdmin" on this database`,
      () => reader.indexUses(database, measured)
    );
    return { kind, totals, collections, indexes };
  });
}

// ── Running operations ──

const contextOf = (adapter: MongoAdapter, client: MongoClient): OperationsContext => {
  const isRouter = adapter.server.isSharded;
  return { isRouter, hasSeveralRouters: isRouter && client.options.hosts.length > 1 };
};

function readRunning(adapter: MongoAdapter, signal: AbortSignal): Promise<MongoOperationsResult> {
  return readInsights(adapter, signal, async (reader, client) => {
    const context = contextOf(adapter, client);
    const { operations, ownOnlyReason } = await reader.operations(context);
    return {
      isRouter: context.isRouter,
      operations:
        operations.kind === 'read'
          ? { kind: 'read', value: listOperations(operations.value) }
          : operations,
      ...(ownOnlyReason && { ownOnlyReason }),
      ...(adapter.isReadOnly && { stopRefusal: READ_ONLY })
    };
  });
}

type StopAnswer = MongoKillOpResult | { readonly refusal: string };

async function stopOperation(
  adapter: MongoAdapter,
  opId: string,
  signal: AbortSignal
): Promise<MongoKillOpResult> {
  // A shard's operation keeps its text as id; the server's own are numbers.
  const op = opId.includes(':') ? opId : Number(opId);
  const answer = await readInsights(
    adapter,
    signal,
    async (reader, client): Promise<StopAnswer> => {
      const { operations } = await reader.operations(contextOf(adapter, client), { opid: op });
      if (operations.kind === 'refused') return { refusal: operations.problem };
      const [operation] = operations.value;
      if (!operation) return { outcome: 'ended' };
      if (operation.stopRefusal) return { refusal: operation.stopRefusal };
      const killed = await reader.part('killOp', STOPS_OPERATIONS, () =>
        reader.command({ killOp: 1, op })
      );
      return killed.kind === 'read' ? { outcome: 'sent' } : { refusal: killed.problem };
    }
  );
  if ('refusal' in answer) throw mongoError('MONGO_REFUSED', answer.refusal);
  return answer;
}

// ── Slow operations ──

function readSlow(
  adapter: MongoAdapter,
  { database, order }: MongoSlowOperationsRequest,
  signal: AbortSignal
): Promise<MongoSlowOperationsResult> {
  // A router answers with an empty list instead of an error.
  if (adapter.server.isSharded) return Promise.resolve({ kind: 'router' });
  return readInsights(adapter, signal, async (reader, client) => {
    const status = await reader.part('the state of the profiler', SEES_PROFILE, async () =>
      readProfilerStatus(await reader.command({ profile: -1 }, database))
    );
    const operations = await reader.part('the recorded operations', SEES_PROFILE, async () => {
      const profile = client.db(database).collection('system.profile', { readPreference });
      // Reading the records is recorded too.
      const filter = { ns: { $ne: `${database}.system.profile` } };
      const found = await profile
        .find(filter, {
          ...reader.options(),
          ...RAW_READ,
          projection: { execStats: 0, locks: 0, storage: 0, flowControl: 0 }
        })
        .sort(order === 'latest' ? { ts: -1 } : { millis: -1, ts: -1 })
        .limit(SLOW_OPERATIONS_MAX)
        .toArray();
      const total =
        found.length < SLOW_OPERATIONS_MAX
          ? found.length
          : await profile.countDocuments(filter, reader.options());
      return { items: found.map(entry => readSlowOperation(replyDocument(entry))), total };
    });
    const member = await reader.member();
    return {
      kind: 'read',
      status,
      operations,
      ...(member && { member }),
      ...(adapter.isReadOnly && { changeRefusal: READ_ONLY })
    };
  });
}

/** A threshold this connection has set on one member. It belongs to the server, not to the database that is profiled. */
interface SetThreshold {
  readonly before: number;
  readonly current: number;
  /** The databases whose profiler this connection turned on. */
  readonly databases: ReadonlySet<string>;
}

const setThresholds = new WeakMap<MongoAdapter, Map<string, SetThreshold>>();

async function setProfiling(
  adapter: MongoAdapter,
  { database, slowMs }: MongoSetProfilingRequest,
  signal: AbortSignal
): Promise<MongoSetProfilingResult> {
  if (adapter.server.isSharded) {
    throw mongoError('MONGO_REFUSED', 'A router has no profiler. Connect to a shard to set one.');
  }
  const thresholds = setThresholds.get(adapter) ?? new Map<string, SetThreshold>();
  setThresholds.set(adapter, thresholds);
  const set = await readInsights(adapter, signal, reader =>
    reader.part('the setting of the profiler', SETS_PROFILER, async () => {
      const member = (await reader.member()) ?? '';
      const found = readProfilerStatus(await reader.command({ profile: -1 }, database)).slowMs;
      const known = thresholds.get(member);
      // Someone else has set another one since: that is the one to keep.
      const own = known?.current === found ? known : undefined;
      const databases = new Set(own?.databases);
      if (slowMs !== undefined) {
        await reader.command({ profile: 1, slowms: slowMs }, database);
        databases.add(database);
        thresholds.set(member, { before: own?.before ?? found, current: slowMs, databases });
        return { slowMs, isPutBack: false };
      }
      databases.delete(database);
      if (!own || databases.size > 0) {
        await reader.command({ profile: 0 }, database);
        if (own) thresholds.set(member, { ...own, databases });
        return { slowMs: found, isPutBack: false };
      }
      await reader.command({ profile: 0, slowms: own.before }, database);
      thresholds.delete(member);
      return { slowMs: own.before, isPutBack: true };
    })
  );
  if (set.kind === 'refused') throw mongoError('MONGO_REFUSED', set.problem);
  return set.value;
}

// ── The log ──

function readLog(
  adapter: MongoAdapter,
  { log, onlyProblems }: MongoServerLogRequest,
  signal: AbortSignal
): Promise<MongoServerLogResult> {
  return readInsights(adapter, signal, async reader => {
    const lines = await reader.part("the server's log (getLog)", CLUSTER_MONITOR, async () => {
      const answer = await reader.command({ getLog: log });
      return readServerLog(answer.log as string[], { onlyProblems });
    });
    const member = await reader.member();
    return { isRouter: adapter.server.isSharded, lines, ...(member && { member }) };
  });
}

export const mongoInsightsOps = {
  'mongo.serverStatus': {
    writes: false,
    run: (adapter, _req, { signal }) => readInsights(adapter, signal, reader => reader.sample())
  },
  'mongo.databaseInsights': {
    writes: false,
    run: (adapter, { database }, { signal }) => readDatabase(adapter, database, signal)
  },
  'mongo.currentOp': {
    writes: false,
    run: (adapter, _req, { signal }) => readRunning(adapter, signal)
  },
  'mongo.killOp': {
    writes: true,
    run: (adapter, { opId }, { signal }) => stopOperation(adapter, opId, signal)
  },
  'mongo.slowOperations': {
    writes: false,
    run: (adapter, request, { signal }) => readSlow(adapter, request, signal)
  },
  'mongo.setProfiling': {
    writes: true,
    run: (adapter, request, { signal }) => setProfiling(adapter, request, signal)
  },
  'mongo.serverLog': {
    writes: false,
    run: (adapter, request, { signal }) => readLog(adapter, request, signal)
  }
} satisfies DialectWorkerOps<MongoAdapter>;
