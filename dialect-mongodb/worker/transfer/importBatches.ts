// ──────────────────────────────────────────────
// importBatches.ts: writes the documents of an import, one batch per call, and says which were not written and why.
// Nothing is sent twice. A batch whose answer never came is unconfirmed, whatever the server did with it.
// ──────────────────────────────────────────────

import {
  MongoBulkWriteError,
  MongoServerError,
  type AnyBulkWriteOperation,
  type MongoClient
} from 'mongodb';
import { planDocumentLookup, type MongoEditTarget } from '@ext/dialect-mongodb/shared/editPlan';
import { readEjsonObject, writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import { mongoError, mongoErrorText } from '@ext/dialect-mongodb/shared/mongoErrors';
import {
  mongoArray,
  mongoObject,
  objectEntry,
  type MongoObject,
  type MongoValue
} from '@ext/dialect-mongodb/shared/mongoValue';
import type { MongoCollectionTarget, MongoWriteOutcome } from '@ext/dialect-mongodb/shared/ops';
import type {
  ExistingIdRule,
  MongoImportBatchRequest,
  MongoImportBatchResult,
  MongoImportCheckRequest,
  MongoImportProblem
} from '@ext/dialect-mongodb/shared/transfer/ops';
import { serverPlaceRefusal } from '@ext/dialect-mongodb/shared/transfer/importTarget';
import type { MongoAdapter } from '../MongoAdapter';
import { readBson } from '../bsonReader';
import { collationOption, toBsonDocument } from '../bsonWriter';
import {
  readCollectionFacts,
  SECONDARY_REFUSAL,
  type MongoCollectionFacts
} from '../mongoCollection';
import { insertDocuments } from '../mongoInserts';
import { readRaw } from '../mongoReads';
import type { MongoRun } from '../mongoRuns';
import { writeScope } from '../mongoSaving';
import { UNKNOWN_WRITE, withSentence, writeFailure } from '../mongoWriteErrors';

/** Not allowed: the server took nothing. "Not the primary" is no such answer, since it may answer the second try. */
const NOTHING_WRITTEN: ReadonlySet<unknown> = new Set([13, 18]);

function refuse(message: string): never {
  throw mongoError('MONGO_REFUSED', message);
}

function assertOwnCollection({ database, collection }: MongoCollectionTarget): void {
  const refusal = serverPlaceRefusal(database, collection);
  if (refusal) refuse(refusal);
}

function assertImportable(
  { target, editRefusal }: MongoCollectionFacts,
  existingIds: ExistingIdRule
): void {
  if (target.collectionKind === 'view') {
    refuse(`"${target.collection}" is a view, which holds no documents of its own.`);
  }
  if (existingIds !== 'replace') return;
  if (target.collectionKind === 'timeseries') {
    refuse('Documents of a time series cannot be replaced.');
  }
  if (editRefusal) refuse(editRefusal);
}

/** Whether the import may start, asked once before the file is read. */
export async function checkImport(
  adapter: MongoAdapter,
  request: MongoImportCheckRequest,
  signal?: AbortSignal
): Promise<void> {
  const { server } = adapter;
  assertOwnCollection(request);
  if (server.isDirectSecondary) refuse(SECONDARY_REFUSAL);
  await adapter.runStoppable(
    async (client, run) => {
      const facts = await readCollectionFacts(client, run, server, request);
      assertImportable(facts, request.existingIds);
      const exists = await client
        .db(request.database)
        .listCollections(
          { name: request.collection },
          { ...run.options(), nameOnly: true, authorizedCollections: true }
        )
        .hasNext();
      if (exists && request.isNewCollection) {
        refuse(`There is a collection "${request.collection}" already.`);
      }
      if (!exists && !request.isNewCollection) {
        refuse(`The collection "${request.collection}" is not there any more.`);
      }
    },
    { signal }
  );
}

export async function importBatch(
  adapter: MongoAdapter,
  request: MongoImportBatchRequest,
  signal?: AbortSignal
): Promise<MongoImportBatchResult> {
  assertOwnCollection(request);
  if (request.existingIds === 'replace') return replaceBatch(adapter, request, signal);
  const { outcomes } = await insertDocuments(
    adapter,
    {
      database: request.database,
      collection: request.collection,
      documentEjsons: request.documentEjsons,
      allOrNothing: false
    },
    signal
  );
  const written = outcomes.filter(({ kind }) => kind === 'done').length;
  const problems = outcomes.flatMap(problemOf);
  if (request.existingIds === 'report') return { written, skipped: 0, problems };
  const existing = await existingDocuments(adapter, request, problems, signal);
  return {
    written,
    skipped: existing.size,
    problems: problems.filter(({ at }) => !existing.has(at))
  };
}

function problemOf(outcome: MongoWriteOutcome, at: number): MongoImportProblem[] {
  switch (outcome.kind) {
    case 'done':
      return [];
    case 'unknown':
      return [{ at, kind: 'unconfirmed', message: outcome.message }];
    case 'failed':
      return [{ at, kind: 'rejected', message: outcome.message }];
    case 'refused':
      return [{ at, kind: 'rejected', message: outcome.reason }];
    default:
      // The others are of edits and deletes, or of a save that is all or nothing.
      return [{ at, kind: 'unconfirmed', message: 'The server gave no clear answer.' }];
  }
}

// ── Skipping ──

/**
 * Which of the rejected documents were rejected although, or because, their `_id` is there: a user who asked to skip
 * those does not want to hear of them.
 */
async function existingDocuments(
  adapter: MongoAdapter,
  request: MongoImportBatchRequest,
  problems: readonly MongoImportProblem[],
  signal: AbortSignal | undefined
): Promise<ReadonlySet<number>> {
  const ids = new Map<number, MongoValue>();
  for (const { at, kind } of problems) {
    const id =
      kind === 'rejected' && objectEntry(readEjsonObject(request.documentEjsons[at]), '_id');
    if (id) ids.set(at, id);
  }
  if (ids.size === 0) return new Set();
  return adapter.runStoppable(
    async (client, run) => {
      const texts = await existingIdTexts(client, run, request, [...ids.values()]);
      const existing = new Set<number>();
      for (const [at, id] of ids) {
        // The server takes 1, 1.0 and NumberLong(1) for the same `_id`, so another text proves nothing.
        if (texts.has(writeEjson(id)) || (await hasId(client, run, request, id))) existing.add(at);
      }
      return existing;
    },
    { signal }
  );
}

async function existingIdTexts(
  client: MongoClient,
  run: MongoRun,
  { database, collection }: MongoCollectionTarget,
  ids: readonly MongoValue[]
): Promise<ReadonlySet<string>> {
  const filter = mongoObject([['_id', mongoObject([['$in', mongoArray(ids)]])]]);
  const found = await client
    .db(database)
    .collection(collection)
    .find(toBsonDocument(filter), {
      ...run.options(),
      raw: true,
      projection: { _id: 1 },
      readPreference: 'primary'
    })
    .toArray();
  return new Set(
    found.flatMap(bytes => {
      const id = objectEntry(readBson(bytes as unknown as Uint8Array), '_id');
      return id ? [writeEjson(id)] : [];
    })
  );
}

async function hasId(
  client: MongoClient,
  run: MongoRun,
  request: MongoCollectionTarget,
  id: MongoValue
): Promise<boolean> {
  const lookup = planDocumentLookup(
    { collection: request.collection, collectionKind: 'collection' },
    mongoObject([['_id', id]])
  );
  return lookup.kind === 'lookup' && !!(await readRaw(client, run, request, lookup));
}

// ── Replacing ──

interface PlannedReplacement {
  readonly at: number;
  readonly operation: AnyBulkWriteOperation;
}

/** By `_id` and shard key; a document without an `_id` replaces nothing, so it is inserted. */
function replacement(
  target: MongoEditTarget,
  document: MongoObject
): AnyBulkWriteOperation | { readonly refusal: string } {
  const bson = toBsonDocument(document);
  if (!objectEntry(document, '_id')) return { insertOne: { document: bson } };
  const lookup = planDocumentLookup(target, document);
  if (lookup.kind === 'refused') return { refusal: lookup.reason };
  return {
    replaceOne: {
      filter: toBsonDocument(lookup.filter),
      replacement: bson,
      upsert: true,
      collation: collationOption(lookup.collation)
    }
  };
}

function replaceBatch(
  adapter: MongoAdapter,
  request: MongoImportBatchRequest,
  signal: AbortSignal | undefined
): Promise<MongoImportBatchResult> {
  const { server } = adapter;
  return adapter.runStoppable(
    async (client, run) => {
      const facts = await readCollectionFacts(client, run, server, request);
      assertImportable(facts, 'replace');
      const problems: MongoImportProblem[] = [];
      const planned: PlannedReplacement[] = [];
      for (const [at, ejson] of request.documentEjsons.entries()) {
        const operation = plannedReplacement(facts.target, ejson);
        if ('refusal' in operation) {
          problems.push({ at, kind: 'rejected', message: operation.refusal });
        } else {
          planned.push({ at, operation });
        }
      }
      if (planned.length > 0) {
        try {
          await writeScope(client, run, request).collection.bulkWrite(
            planned.map(({ operation }) => operation),
            { ...run.options(), ordered: false, forceServerObjectId: true }
          );
        } catch (err) {
          problems.push(...replaceProblems(err, planned));
        }
      }
      return { written: request.documentEjsons.length - problems.length, skipped: 0, problems };
    },
    { signal }
  );
}

function plannedReplacement(
  target: MongoEditTarget,
  ejson: string
): AnyBulkWriteOperation | { readonly refusal: string } {
  try {
    return replacement(target, readEjsonObject(ejson));
  } catch (err) {
    const failure = writeFailure(err);
    return { refusal: failure.kind === 'refused' ? failure.reason : failure.message };
  }
}

/**
 * The driver wraps every error of a bulk write in the same class, a lost connection included, and then lists no write
 * errors. So only what is listed was rejected for certain; without a list the whole batch is unconfirmed, unless the
 * server said that it took nothing.
 */
export function replaceProblems(
  err: unknown,
  planned: readonly { readonly at: number }[]
): MongoImportProblem[] {
  const all = (kind: MongoImportProblem['kind'], message: string) =>
    planned.map(({ at }): MongoImportProblem => ({ at, kind, message }));
  const failure = writeFailure(err);
  const message = failure.kind === 'refused' ? failure.reason : failure.message;
  if (!(err instanceof MongoBulkWriteError)) {
    const isRejected = failure.kind !== 'unknown' && err instanceof MongoServerError;
    return all(isRejected ? 'rejected' : 'unconfirmed', message);
  }
  const listed = [err.writeErrors].flat();
  if (
    listed.length === 0 &&
    (NOTHING_WRITTEN.has(err.code) || err.hasErrorLabel('NoWritesPerformed'))
  )
    return all('rejected', message);
  const rejected = new Map(
    listed.map(({ index, errmsg }) => [planned[index]?.at, mongoErrorText(errmsg ?? err)])
  );
  const concern = err.result.getWriteConcernError();
  if (listed.length > 0 && !concern) {
    return planned.flatMap(({ at }): MongoImportProblem[] => {
      const reason = rejected.get(at);
      return reason === undefined ? [] : [{ at, kind: 'rejected', message: reason }];
    });
  }
  const unsure = concern
    ? `Written, but not confirmed as the connection asks: ${mongoErrorText(concern.errmsg ?? err)}`
    : withSentence(mongoErrorText(err), UNKNOWN_WRITE);
  return planned.map(({ at }) => {
    const reason = rejected.get(at);
    return reason === undefined
      ? { at, kind: 'unconfirmed', message: unsure }
      : { at, kind: 'rejected', message: reason };
  });
}
