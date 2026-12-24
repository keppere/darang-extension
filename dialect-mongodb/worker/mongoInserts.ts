// ──────────────────────────────────────────────
// mongoInserts.ts: new documents, in one batch, with an outcome for each.
// ──────────────────────────────────────────────

import { MongoBulkWriteError, ObjectId, type Document } from 'mongodb';
import { bsonByteLength } from '@ext/dialect-mongodb/shared/bsonSize';
import { planDocumentLookup, type MongoEditTarget } from '@ext/dialect-mongodb/shared/editPlan';
import { readEjsonObject, writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import {
  mongoObject,
  type MongoEntry,
  type MongoObject
} from '@ext/dialect-mongodb/shared/mongoValue';
import type {
  MongoInsertDocumentsRequest,
  MongoWriteOutcome,
  MongoWriteResult
} from '@ext/dialect-mongodb/shared/ops';
import type { MongoAdapter } from './MongoAdapter';
import { toBsonDocument } from './bsonWriter';
import { readCollectionFacts, SECONDARY_REFUSAL } from './mongoCollection';
import {
  inTransaction,
  NO_TRANSACTIONS,
  refusedAll,
  savedDocument,
  undoneFailure,
  writeFailure,
  writeScope,
  type MongoWriteFailure,
  type WriteScope
} from './mongoSaving';

const MAX_DOCUMENT_BYTES = 16 * 1024 * 1024;

interface NewDocument {
  readonly kind: 'new';
  readonly document: MongoObject;
  readonly bson: Document;
}

/** With its `_id` first, where the server puts it, and a new one if it has none, so that it can be found again. */
function newDocument(ejson: string): NewDocument | MongoWriteFailure {
  try {
    const { entries } = readEjsonObject(ejson);
    const id: MongoEntry = entries.find(([key]) => key === '_id') ?? [
      '_id',
      { kind: 'objectId', hex: new ObjectId().toHexString() }
    ];
    const document = mongoObject([id, ...entries.filter(entry => entry !== id)]);
    if (bsonByteLength(document) > MAX_DOCUMENT_BYTES) {
      return { kind: 'refused', reason: 'The document is larger than 16 MB, which is the limit.' };
    }
    return { kind: 'new', document, bson: toBsonDocument(document) };
  } catch (err) {
    return writeFailure(err);
  }
}

function insertBatch(
  { collection, run }: WriteScope,
  documents: readonly NewDocument[],
  ordered: boolean
): Promise<unknown> {
  return collection.insertMany(
    documents.map(({ bson }) => bson),
    // Otherwise the driver replaces an `_id` of null.
    { ...run.options(), ordered, forceServerObjectId: true }
  );
}

interface BatchFailure {
  /** By place in the batch. */
  readonly failed: ReadonlyMap<number, MongoWriteFailure>;
  /** What became of the others; absent when they are saved. */
  readonly rest?: MongoWriteFailure;
}

function batchFailure(err: unknown): BatchFailure {
  if (!(err instanceof MongoBulkWriteError)) return { failed: new Map(), rest: writeFailure(err) };
  const failed = new Map(
    [err.writeErrors]
      .flat()
      .map(({ index, errmsg }): [number, MongoWriteFailure] => [
        index,
        { kind: 'failed', message: errmsg ?? err.message }
      ])
  );
  const unconfirmed = err.result.getWriteConcernError();
  if (!unconfirmed) return { failed };
  const message = `Written, but not confirmed as the connection asks: ${unconfirmed.errmsg ?? err.message}`;
  return { failed, rest: { kind: 'unknown', message } };
}

/** The server puts its own clock in place of an empty timestamp at the top of a new document. */
function getsServerClock(document: MongoObject): boolean {
  return document.entries.some(
    ([, value]) => value.kind === 'timestamp' && value.seconds === 0 && value.increment === 0
  );
}

async function inserted(
  scope: WriteScope,
  target: MongoEditTarget,
  document: MongoObject
): Promise<MongoWriteOutcome> {
  if (!getsServerClock(document)) return { kind: 'done', documentEjson: writeEjson(document) };
  const lookup = planDocumentLookup(target, document);
  if (lookup.kind === 'refused') return { kind: 'done' };
  return savedDocument(scope, { keyFilter: lookup.filter, collation: lookup.collation });
}

type Entry = NewDocument | MongoWriteFailure;

const isNew = (entry: Entry): entry is NewDocument => entry.kind === 'new';

async function insertEach(
  scope: WriteScope,
  target: MongoEditTarget,
  entries: readonly Entry[]
): Promise<MongoWriteOutcome[]> {
  const batch = entries.filter(isNew);
  let failure: BatchFailure = { failed: new Map() };
  try {
    if (batch.length > 0) await insertBatch(scope, batch, false);
  } catch (err) {
    failure = batchFailure(err);
  }
  const outcomes: MongoWriteOutcome[] = [];
  let place = 0;
  for (const entry of entries) {
    if (isNew(entry)) {
      const problem = failure.failed.get(place++) ?? failure.rest;
      outcomes.push(problem ?? (await inserted(scope, target, entry.document)));
    } else {
      outcomes.push(entry);
    }
  }
  return outcomes;
}

async function insertTogether(
  scope: WriteScope,
  target: MongoEditTarget,
  entries: readonly Entry[]
): Promise<MongoWriteOutcome[]> {
  const batch = entries.filter(isNew);
  if (batch.length < entries.length || batch.length === 0) {
    return entries.map(entry => (isNew(entry) ? { kind: 'notSaved' } : entry));
  }
  const result = await inTransaction(scope, async () => {
    try {
      await insertBatch(scope, batch, true);
      return undefined;
    } catch (err) {
      return batchFailure(err);
    }
  });
  if (result.kind === 'notCommitted') return batch.map(() => result.outcome);
  if (result.kind === 'undone') {
    const { failed, rest } = result.why;
    const others: MongoWriteOutcome =
      failed.size === 0 && rest ? undoneFailure(rest) : { kind: 'notSaved' };
    return batch.map((_, place) => failed.get(place) ?? others);
  }
  const outcomes: MongoWriteOutcome[] = [];
  for (const { document } of batch) outcomes.push(await inserted(scope, target, document));
  return outcomes;
}

export function insertDocuments(
  adapter: MongoAdapter,
  request: MongoInsertDocumentsRequest,
  signal?: AbortSignal
): Promise<MongoWriteResult> {
  const { server } = adapter;
  const { documentEjsons, allOrNothing } = request;
  return adapter.runStoppable(
    async (client, run) => {
      const { target } = await readCollectionFacts(client, run, server, request);
      const refusal = insertRefusal(target, allOrNothing && !server.hasTransactions);
      if (refusal) return refusedAll(documentEjsons.length, refusal);
      if (server.isDirectSecondary) return refusedAll(documentEjsons.length, SECONDARY_REFUSAL);
      const scope = writeScope(client, run, request);
      const entries = documentEjsons.map(newDocument);
      const insert = allOrNothing ? insertTogether : insertEach;
      return { outcomes: await insert(scope, target, entries) };
    },
    { signal }
  );
}

function insertRefusal(target: MongoEditTarget, lacksTransactions: boolean): string | undefined {
  if (target.collectionKind === 'view') return 'A view is read-only.';
  if (target.collection.startsWith('system.')) return 'System collections are read-only here.';
  return lacksTransactions ? NO_TRANSACTIONS : undefined;
}
