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
  writeScope,
  type WriteScope
} from './mongoSaving';
import {
  isStopped,
  sendWrite,
  undoneFailure,
  writeFailure,
  type MongoWriteFailure,
  type SentWrite
} from './mongoWriteErrors';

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
): Promise<SentWrite<unknown>> {
  return sendWrite(run, options =>
    collection.insertMany(
      documents.map(({ bson }) => bson),
      // Otherwise the driver replaces an `_id` of null.
      { ...options, ordered, forceServerObjectId: true }
    )
  );
}

/** What went wrong with the document at a place in the batch, if anything. */
type BatchProblems = (place: number) => MongoWriteFailure | undefined;

/** The documents the server refused, by their place in the batch. The error's own list is empty in some cases. */
function refusedDocuments(err: MongoBulkWriteError): ReadonlyMap<number, MongoWriteFailure> {
  return new Map(
    err.result
      .getWriteErrors()
      .map(({ index, errmsg }) => [index, { kind: 'failed', message: errmsg ?? err.message }])
  );
}

/** Of a batch that was not in a transaction. The driver may have sent it in parts, one after the other. */
function batchProblems({
  err,
  isNumbered
}: Extract<SentWrite<unknown>, { kind: 'threw' }>): BatchProblems {
  if (!(err instanceof MongoBulkWriteError)) {
    const failure = writeFailure(err, isNumbered);
    return () => failure;
  }
  const refused = refusedDocuments(err);
  const answered = err.result.insertedCount + refused.size;
  const unconfirmed = err.result.getWriteConcernError();
  const ofAnswered: MongoWriteFailure | undefined = unconfirmed && {
    kind: 'unknown',
    message: `Written, but not confirmed as the connection asks: ${unconfirmed.errmsg ?? err.message}`
  };
  const ofRest: MongoWriteFailure = unconfirmed
    ? {
        kind: 'failed',
        message: 'Not tried, because the server did not confirm the documents before it.'
      }
    : writeFailure(err, isNumbered);
  return place => refused.get(place) ?? (place < answered ? ofAnswered : ofRest);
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
  let problemAt: BatchProblems = () => undefined;
  if (batch.length > 0) {
    try {
      const sent = await insertBatch(scope, batch, false);
      if (sent.kind === 'threw') problemAt = batchProblems(sent);
    } catch (err) {
      if (!isStopped(err)) throw err;
      return entries.map(entry => (isNew(entry) ? { kind: 'notSaved' } : entry));
    }
  }
  const outcomes: MongoWriteOutcome[] = [];
  let place = 0;
  for (const entry of entries) {
    outcomes.push(
      isNew(entry) ? (problemAt(place++) ?? (await inserted(scope, target, entry.document))) : entry
    );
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
    const sent = await insertBatch(scope, batch, true);
    return sent.kind === 'threw' ? sent : undefined;
  });
  if (result.kind === 'stopped') return batch.map(() => ({ kind: 'notSaved' }));
  if (result.kind === 'notCommitted') return batch.map(() => result.outcome);
  if (result.kind === 'undone') {
    const { err } = result.why;
    const refused = err instanceof MongoBulkWriteError ? refusedDocuments(err) : undefined;
    if (!refused?.size) return batch.map(() => undoneFailure(err));
    return batch.map((_, place) => refused.get(place) ?? { kind: 'notSaved' });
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
