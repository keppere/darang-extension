// ──────────────────────────────────────────────
// mongoCollection.ts: what a collection is, as the server knows it: its kind, options, shard key and whether its documents
// can be edited. Looked up for every request: a collection can be dropped, or sharded, between two of them.
// ──────────────────────────────────────────────

import { MongoServerError, type Document, type MongoClient } from 'mongodb';
import {
  collectionEditRefusal,
  collectionInsertRefusal,
  type MongoEditTarget
} from '@ext/dialect-mongodb/shared/editPlan';
import { mongoObject, objectEntry, type MongoObject } from '@ext/dialect-mongodb/shared/mongoValue';
import type {
  MongoCollectionTarget,
  MongoMissingCollection
} from '@ext/dialect-mongodb/shared/ops';
import type { MongoPlaceFacts } from './MongoAdapter.core';
import { readBson } from './bsonReader';
import type { MongoRun } from './mongoRuns';

export interface MongoCollectionFacts {
  readonly target: MongoEditTarget;
  /** `validator`, `collation`, `viewOn` and the rest. */
  readonly options: MongoObject;
  /** Views, time series and a few collections of the server itself have none. */
  readonly hasIdIndex: boolean;
  /** There is no such collection, or not yet. */
  readonly isMissing: boolean;
  /** `_id` is unique only within a shard, unless the collection is sharded by it. */
  readonly idsMayRepeat: boolean;
  /** Why no document can be changed or deleted, and why none can be added. */
  readonly editRefusal?: string;
  readonly insertRefusal?: string;
}

const UNKNOWN_SHARD_KEY =
  'This collection is sharded and your user cannot see by which fields, so its documents cannot be told apart safely. Ask for read access to the database "config".';

export const SECONDARY_REFUSAL = 'This server is a secondary, which takes no changes.';

const UNAUTHORIZED = 13;
/** The aggregation stage is not known to this server. */
const UNRECOGNIZED_STAGE = 40324;

function hasCode(err: unknown, ...codes: number[]): boolean {
  return err instanceof MongoServerError && codes.includes(Number(err.code));
}

interface Listed {
  readonly kind: MongoEditTarget['collectionKind'];
  readonly options: MongoObject;
  readonly hasIdIndex: boolean;
  readonly isMissing?: boolean;
}

async function listed(
  client: MongoClient,
  run: MongoRun,
  { database, collection }: MongoCollectionTarget
): Promise<Listed> {
  const list = (nameOnly: boolean) =>
    client
      .db(database)
      .listCollections(
        { name: collection },
        {
          ...run.options(),
          nameOnly,
          authorizedCollections: true,
          readPreference: client.readPreference,
          raw: true
        }
      )
      .toArray();
  let found: unknown[];
  let isNameOnly = false;
  try {
    found = await list(false);
  } catch (err) {
    if (!hasCode(err, UNAUTHORIZED)) throw err;
    // A user with rights on this collection only may still ask what it is, but not for its options.
    isNameOnly = true;
    found = await list(true);
  }
  // Not created yet: the first document makes it an ordinary collection.
  if (found.length === 0) {
    return { kind: 'collection', options: mongoObject(), hasIdIndex: true, isMissing: true };
  }
  const entry = readBson(found[0] as Uint8Array);
  const type = objectEntry(entry, 'type');
  const options = objectEntry(entry, 'options');
  const isKnownKind =
    type?.kind === 'string' && (type.value === 'view' || type.value === 'timeseries');
  const known = options?.kind === 'object' ? options : mongoObject();
  return {
    kind: isKnownKind ? (type.value as Listed['kind']) : 'collection',
    options: known,
    hasIdIndex:
      !isKnownKind &&
      (isNameOnly ||
        objectEntry(entry, 'idIndex') !== undefined ||
        objectEntry(known, 'clusteredIndex') !== undefined)
  };
}

/** The shard key's fields, none for a collection that is not sharded, `hidden` when the user may not see them. */
async function shardKeyOf(
  client: MongoClient,
  run: MongoRun,
  { database, collection }: MongoCollectionTarget
): Promise<readonly string[] | 'hidden' | undefined> {
  const namespace = `${database}.${collection}`;
  const readPreference = client.readPreference;
  try {
    // Open to whoever can list the collection, on servers that have it.
    const [entry] = await client
      .db(database)
      .aggregate<{ sharded?: boolean; shardKey?: Document }>(
        [{ $listClusterCatalog: { shards: false } }, { $match: { ns: namespace } }],
        { ...run.options(), readPreference }
      )
      .toArray();
    if (entry) return entry.sharded ? Object.keys(entry.shardKey ?? {}) : undefined;
  } catch (err) {
    if (!hasCode(err, UNAUTHORIZED, UNRECOGNIZED_STAGE)) throw err;
  }
  try {
    const entry = await client
      .db('config')
      .collection<{ _id: string; key?: Document; dropped?: boolean; unsplittable?: boolean }>(
        'collections'
      )
      .findOne({ _id: namespace }, run.options());
    // An unsharded collection that was moved to another shard is listed too.
    return entry && !entry.dropped && !entry.unsplittable
      ? Object.keys(entry.key ?? {})
      : undefined;
  } catch (err) {
    if (!hasCode(err, UNAUTHORIZED)) throw err;
  }
  const { session, comment, maxTimeMS } = run.options();
  try {
    const stats = await client
      .db(database)
      .command({ collStats: collection, comment, maxTimeMS }, { session, readPreference });
    return stats.sharded === true ? 'hidden' : undefined;
  } catch (err) {
    if (err instanceof MongoServerError) return 'hidden';
    throw err;
  }
}

/** The server keeps its own records there: the shards and chunks of a cluster, the oplog of a replica set. */
const SERVER_DATABASES: ReadonlySet<string> = new Set(['config', 'local']);

/** Why nothing can be written at all, whatever the collection. */
function placeRefusalOf(
  database: string,
  { isReadOnly, isDirectSecondary }: MongoPlaceFacts
): string | undefined {
  if (SERVER_DATABASES.has(database)) {
    return `The database "${database}" belongs to the server and is read-only here.`;
  }
  if (isReadOnly) return 'This connection is read-only.';
  return isDirectSecondary ? SECONDARY_REFUSAL : undefined;
}

/** Whether an empty collection is one that does not exist, or a view of one. */
export async function missingCollection(
  client: MongoClient,
  run: MongoRun,
  { database }: MongoCollectionTarget,
  { isMissing, options }: MongoCollectionFacts
): Promise<MongoMissingCollection | undefined> {
  if (isMissing) return {};
  const source = objectEntry(options, 'viewOn');
  if (source?.kind !== 'string') return undefined;
  const { isMissing: isSourceMissing } = await listed(client, run, {
    database,
    collection: source.value
  });
  return isSourceMissing ? { source: source.value } : undefined;
}

export async function readCollectionFacts(
  client: MongoClient,
  run: MongoRun,
  server: MongoPlaceFacts,
  request: MongoCollectionTarget
): Promise<MongoCollectionFacts> {
  const { kind, options, hasIdIndex, isMissing = false } = await listed(client, run, request);
  const shardKey =
    server.isSharded && kind === 'collection' ? await shardKeyOf(client, run, request) : undefined;
  const capped = objectEntry(options, 'capped');
  const target: MongoEditTarget = {
    collection: request.collection,
    collectionKind: kind,
    capped: capped?.kind === 'bool' && capped.value,
    ...(shardKey && shardKey !== 'hidden' ? { shardKey } : {})
  };
  const placeRefusal = placeRefusalOf(request.database, server);
  const editRefusal =
    collectionEditRefusal(target) ??
    placeRefusal ??
    (shardKey === 'hidden' ? UNKNOWN_SHARD_KEY : undefined);
  const insertRefusal = collectionInsertRefusal(target) ?? placeRefusal;
  const isShardedById = shardKey?.length === 1 && shardKey[0] === '_id';
  return {
    target,
    options,
    hasIdIndex,
    isMissing,
    idsMayRepeat: shardKey !== undefined && !isShardedById,
    ...(editRefusal ? { editRefusal } : {}),
    ...(insertRefusal ? { insertRefusal } : {})
  };
}
