// ──────────────────────────────────────────────
// ops.indexes.ts: the indexes of a collection: listing them with their size and use, creating, hiding and dropping them.
// ──────────────────────────────────────────────

import { Int32, type Collection, type Document } from 'mongodb';
import type { DialectWorkerOps } from '@host/worker/dialect';
import { mongoError, mongoErrorText } from '@ext/dialect-mongodb/shared';
import { errorCode } from '@shared/utils/errors';
import {
  defaultIndexName,
  indexKeyValue,
  indexNameProtection,
  readIndexDescription,
  type MongoCreateIndexRequest,
  type MongoIndex,
  type MongoIndexUse,
  type MongoListIndexesResult
} from '@ext/dialect-mongodb/shared/indexOps';
import type { MongoCollectionTarget } from '@ext/dialect-mongodb/shared/ops';
import type { MongoAdapter } from './MongoAdapter';
import { NO_TIME_LIMIT, type MongoRun } from './mongoRuns';
import { storedValue } from './ops.schema';
import { readRaw } from './schemaAnalysis';

type Measured<T> = { readonly values: ReadonlyMap<string, T> } | { readonly unavailable: string };

export function listIndexes(
  adapter: MongoAdapter,
  { database, collection }: MongoCollectionTarget,
  signal?: AbortSignal
): Promise<MongoListIndexesResult> {
  return adapter.runStoppable(
    async (client, run) => {
      const source = client.db(database).collection(collection);
      const raw = await source.listIndexes({ ...run.options(), raw: true }).toArray();
      const building = new Set<string>();
      const sizes = await measure('The size of the indexes', 'read', () => indexSizes(source, run));
      const uses = await measure('The use of the indexes', 'clusterMonitor', () =>
        indexUses(source, run, building)
      );
      const indexes = raw.map((description): MongoIndex => {
        const index = readIndexDescription(readRaw(description));
        const sizeBytes = valueOf(sizes, index.name);
        const use = valueOf(uses, index.name);
        return {
          ...index,
          isBuilding: building.has(index.name),
          ...(sizeBytes !== undefined && { sizeBytes }),
          ...(use && { use })
        };
      });
      return {
        indexes,
        ...('unavailable' in sizes && { sizeUnavailable: sizes.unavailable }),
        ...('unavailable' in uses && { useUnavailable: uses.unavailable }),
        ...(adapter.isReadOnly && { changeRefusal: 'This connection is read-only.' })
      };
    },
    { signal }
  );
}

function valueOf<T>(measured: Measured<T>, name: string): T | undefined {
  return 'values' in measured ? measured.values.get(name) : undefined;
}

/** Sizes and uses are extras that need privileges of their own: the list stands without them. */
async function measure<T>(
  what: string,
  role: string,
  read: () => Promise<Map<string, T>>
): Promise<Measured<T>> {
  try {
    return { values: await read() };
  } catch (err) {
    const { code, codeName } = err as { code?: unknown; codeName?: unknown };
    // Not an answer of the server: the run was stopped or the connection lost.
    if (typeof code !== 'number') throw err;
    return {
      unavailable:
        codeName === 'Unauthorized'
          ? `${what} is not shown: it needs a role that allows it, such as ${role}.`
          : `${what} is not shown: ${mongoErrorText(err)}`
    };
  }
}

/** One document for each shard. */
async function indexSizes(source: Collection, run: MongoRun): Promise<Map<string, number>> {
  const stats = await source
    .aggregate([{ $collStats: { storageStats: {} } }], run.options())
    .toArray();
  const sizes = new Map<string, number>();
  for (const { storageStats } of stats) {
    const perIndex = Object.entries((storageStats as Document | undefined)?.indexSizes ?? {});
    for (const [name, size] of perIndex) sizes.set(name, (sizes.get(name) ?? 0) + Number(size));
  }
  return sizes;
}

/** One document for each index and shard. Counts add up; the time is that of the shard that counts the shortest. */
async function indexUses(
  source: Collection,
  run: MongoRun,
  building: Set<string>
): Promise<Map<string, MongoIndexUse>> {
  const stats = await source.aggregate([{ $indexStats: {} }], run.options()).toArray();
  const uses = new Map<string, MongoIndexUse>();
  for (const { name, accesses, building: isBuilding } of stats) {
    if (isBuilding === true) building.add(String(name));
    const { ops, since } = (accesses ?? {}) as { ops?: unknown; since?: unknown };
    const known = uses.get(String(name));
    const times = [known?.sinceMs, since instanceof Date ? since.getTime() : undefined];
    const sinceMs = Math.max(...times.filter(time => time !== undefined));
    uses.set(String(name), {
      operations: (known?.operations ?? 0) + Number(ops ?? 0),
      ...(Number.isFinite(sinceMs) && { sinceMs })
    });
  }
  return uses;
}

function indexSpecification(name: string, request: MongoCreateIndexRequest): Document {
  const { keys, isUnique, isSparse, isHidden } = request;
  const { expireAfterSeconds, partialFilterEjson, collationEjson } = request;
  const direction = (value: number | string) =>
    typeof value === 'number' ? new Int32(value) : value;
  return {
    // A `Map`, since a field can be called `0`.
    key: new Map(keys.map(({ field, kind }) => [field, direction(indexKeyValue(kind))])),
    name,
    // Only what is asked for: some kinds of index refuse an option even when it is off.
    ...(isUnique && { unique: true }),
    ...(isSparse && { sparse: true }),
    ...(isHidden && { hidden: true }),
    ...(expireAfterSeconds !== undefined && { expireAfterSeconds }),
    ...(partialFilterEjson !== undefined && {
      partialFilterExpression: storedValue(partialFilterEjson, 'The partial filter', 'object')
    }),
    ...(collationEjson !== undefined && {
      collation: storedValue(collationEjson, 'The collation', 'object')
    })
  };
}

/** A router answers with the reply of every shard. */
function builtNothing(reply: Document): boolean {
  const { raw } = reply;
  const replies = raw && typeof raw === 'object' ? Object.values(raw as Document) : [reply];
  return replies.every(
    ({ numIndexesBefore, numIndexesAfter }: Document) =>
      numIndexesBefore !== undefined && Number(numIndexesBefore) === Number(numIndexesAfter)
  );
}

function assertChangeable(index: string): void {
  const protection = indexNameProtection(index);
  if (protection) throw mongoError('MONGO_UNSUPPORTED', protection);
}

export const mongoIndexOps = {
  'mongo.listIndexes': {
    writes: false,
    run: (adapter, target, { signal }) => listIndexes(adapter, target, signal)
  },

  'mongo.createIndex': {
    writes: true,
    async run(adapter, request, { signal }) {
      const { database, collection, keys } = request;
      const name = request.name ?? defaultIndexName(keys);
      assertChangeable(name);
      const command = {
        createIndexes: collection,
        indexes: [indexSpecification(name, request)]
      };
      const reply = await adapter.runStoppable(
        (client, run) => client.db(database).command(command, run.options()),
        { signal, maxTimeMs: NO_TIME_LIMIT }
      );
      return { name, existed: builtNothing(reply) };
    }
  },

  'mongo.setIndexHidden': {
    writes: true,
    async run(adapter, { database, collection, index, isHidden }, { signal }) {
      assertChangeable(index);
      const command = { collMod: collection, index: { name: index, hidden: isHidden } };
      await adapter.runStoppable(
        (client, run) => client.db(database).command(command, run.options()),
        { signal }
      );
      return { done: true };
    }
  },

  'mongo.dropIndex': {
    writes: true,
    async run(adapter, { database, collection, index }, { signal }) {
      assertChangeable(index);
      try {
        await adapter.runStoppable(
          (client, run) =>
            client.db(database).command({ dropIndexes: collection, index }, run.options()),
          { signal }
        );
      } catch (err) {
        // Since 9.0 the server says nothing of an index that was gone.
        if (errorCode(err) === 'IndexNotFound') return { wasGone: true };
        throw err;
      }
      return { wasGone: false };
    }
  }
} satisfies DialectWorkerOps<MongoAdapter>;
