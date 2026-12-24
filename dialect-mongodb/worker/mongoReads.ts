// ──────────────────────────────────────────────
// mongoReads.ts: pages of documents, one document, and counts.
//
// Documents are read raw, one by one, and measured before they are decoded, so that a page of 16 MB documents neither
// fills the memory of this process nor the message to the window.
// ──────────────────────────────────────────────

import {
  MaxKey,
  MongoServerError,
  type Document,
  type FindCursor,
  type FindOptions,
  type MongoClient,
  type ReadPreference
} from 'mongodb';
import { planDocumentLookup, type MongoEditTarget } from '@ext/dialect-mongodb/shared/editPlan';
import { readEjson, readEjsonObject, writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import { guardMongoCommand } from '@ext/dialect-mongodb/shared/mongoGuard';
import type { MongoCommand } from '@ext/dialect-mongodb/shared/mongoScript';
import { mongoObject, objectEntry, type MongoObject } from '@ext/dialect-mongodb/shared/mongoValue';
import { mongoError } from '@ext/dialect-mongodb/shared/mongoErrors';
import type {
  MongoCollectionInfo,
  MongoCollectionTarget,
  MongoCountRequest,
  MongoCountResult,
  MongoFindPageRequest,
  MongoFindPageResult,
  MongoPageDocument,
  MongoPageStart,
  MongoReadDocumentRequest,
  MongoReadDocumentResult
} from '@ext/dialect-mongodb/shared/ops';
import type { MongoAdapter } from './MongoAdapter';
import { readBson, readBsonFields } from './bsonReader';
import { collationOption, toBson, toBsonDocument } from './bsonWriter';
import { readCollectionFacts, type MongoCollectionFacts } from './mongoCollection';
import { idOrder, sortsInMemory, type ListedIndex } from './mongoPaging';
import type { MongoRun } from './mongoRuns';

const MEGABYTE = 1024 * 1024;
export const MAX_PAGE_BYTES = 8 * MEGABYTE;
/** A larger document is sent as a stub. */
export const MAX_PAGE_DOCUMENT_BYTES = MEGABYTE;

const EMPTY = mongoObject();

function objectOf(ejson: string | undefined): MongoObject | undefined {
  return ejson === undefined ? undefined : readEjsonObject(ejson);
}

/** What the user typed may carry JavaScript for the server, which a read-only connection does not run. */
function assertAllowed(adapter: MongoAdapter, command: MongoCommand): void {
  if (!adapter.isReadOnly) return;
  const { readOnlyRefusal } = guardMongoCommand(command);
  if (readOnlyRefusal) throw mongoError('MONGO_READ_ONLY', readOnlyRefusal);
}

/** The key of a document too large to send: `_id` and the shard key's fields, read past everything else. */
function stubKey(bytes: Uint8Array, shardKey: readonly string[] = []): MongoObject {
  const names = new Set(['_id', ...shardKey.map(field => field.split('.')[0])]);
  return readBsonFields(bytes, names);
}

function pageDocument(bytes: Uint8Array, target: MongoEditTarget): MongoPageDocument {
  const byteLength = bytes.byteLength;
  if (byteLength > MAX_PAGE_DOCUMENT_BYTES) {
    return { kind: 'stub', keyEjson: writeEjson(stubKey(bytes, target.shardKey)), byteLength };
  }
  return { kind: 'document', documentEjson: writeEjson(readBson(bytes)), byteLength };
}

/** The document's `_id` as text to compare. */
function idText(bytes: Uint8Array): string | undefined {
  const id = objectEntry(readBsonFields(bytes, new Set(['_id'])), '_id');
  return id && writeEjson(id);
}

/** Undefined when they cannot be listed: not every user may, and a missing collection has none. */
async function listIndexes(
  client: MongoClient,
  run: MongoRun,
  { database, collection }: MongoCollectionTarget
): Promise<ListedIndex[] | undefined> {
  const options = { ...run.options(), raw: true, readPreference: client.readPreference };
  let found: unknown[];
  try {
    found = await client.db(database).collection(collection).listIndexes(options).toArray();
  } catch (err) {
    if (err instanceof MongoServerError) return undefined;
    throw err;
  }
  return found.map(bytes => {
    const index = readBson(bytes as Uint8Array);
    const isOn = (name: string) => {
      const value = objectEntry(index, name);
      return value?.kind === 'bool' && value.value;
    };
    const key = objectEntry(index, 'key');
    const collation = objectEntry(index, 'collation');
    return {
      key: key?.kind === 'object' ? key : EMPTY,
      isHidden: isOn('hidden'),
      isSparse: isOn('sparse'),
      isPartial: objectEntry(index, 'partialFilterExpression') !== undefined,
      ...(collation?.kind === 'object' ? { collation } : {})
    };
  });
}

interface PageQuery {
  readonly filter: MongoObject;
  readonly projection?: MongoObject;
  readonly sort?: MongoObject;
  readonly collation?: MongoObject;
}

function pageQuery(req: MongoFindPageRequest): PageQuery {
  return {
    filter: objectOf(req.filterEjson) ?? EMPTY,
    projection: objectOf(req.projectionEjson),
    sort: objectOf(req.sortEjson),
    collation: objectOf(req.collationEjson)
  };
}

/** `simple` is how a query asks for no collation at all. */
function effectiveCollation(
  wanted: MongoObject | undefined,
  { options }: MongoCollectionFacts
): MongoObject | undefined {
  const own = objectEntry(options, 'collation');
  const collation = wanted ?? (own?.kind === 'object' ? own : undefined);
  const locale = collation && objectEntry(collation, 'locale');
  return locale?.kind === 'string' && locale.value === 'simple' ? undefined : collation;
}

/** The driver checks each direction and knows `$meta` only in a plain object. */
function driverSort(sort: MongoObject): Map<string, 1 | -1> {
  const directions = sort.entries.map(([field, value]): [string, unknown] => [
    field,
    value.kind === 'object' ? Object.fromEntries(toBsonDocument(value).entries()) : toBson(value)
  ]);
  return new Map(directions) as Map<string, 1 | -1>;
}

/** Where to start in `_id` order: `min` takes the last document of the previous page with it, `max` does not. */
function startBound(direction: 1 | -1, start: MongoPageStart | undefined): FindOptions {
  if (start?.kind !== 'after') return {};
  const bound = { _id: toBson(readEjson(start.idEjson)) };
  return { hint: { _id: 1 }, ...(direction === 1 ? { min: bound } : { max: bound }) };
}

export function findPage(
  adapter: MongoAdapter,
  req: MongoFindPageRequest,
  signal?: AbortSignal
): Promise<MongoFindPageResult> {
  return adapter.runStoppable(
    async (client, run) => {
      const query = pageQuery(req);
      const { filter, projection, sort, collation } = query;
      const options = Object.entries({ projection, sort, collation }).flatMap(
        ([name, value]): [string, MongoObject][] => (value ? [[name, value]] : [])
      );
      assertAllowed(adapter, {
        kind: 'find',
        collection: req.collection,
        filter,
        options: mongoObject(options)
      });
      const facts = await readCollectionFacts(client, run, adapter.server, req);
      const direction = idOrder(query, facts.hasIdIndex);
      if (req.start?.kind === 'after' && !direction) {
        throw mongoError('MONGO_REFUSED', 'This query cannot go on from a document. Start again.');
      }
      const isSortedInMemory =
        !direction &&
        !!sort &&
        facts.target.collectionKind === 'collection' &&
        sortsInMemory(
          (await listIndexes(client, run, req)) ?? [{ key: sort }],
          filter,
          sort,
          effectiveCollation(collation, facts)
        );
      const skip = req.start?.kind === 'skip' ? req.start.skip : 0;
      // One more tells whether there is a next page, and one is the last document of the previous one.
      const wanted = req.limit + 2;
      const collectionToRead = client.db(req.database).collection(req.collection);
      const find = (selection: Document, extra: FindOptions) =>
        collectionToRead.find(selection, {
          ...run.options(),
          raw: true,
          ...(projection ? { projection: toBsonDocument(projection) } : {}),
          ...(collation ? { collation: collationOption(collation) } : {}),
          ...(facts.idsMayRepeat ? { batchSize: wanted } : { limit: wanted }),
          ...extra
        });
      const selection = toBsonDocument(filter);
      const parts = [
        () =>
          find(selection, {
            ...(direction ? { sort: { _id: direction }, ...startBound(direction, req.start) } : {}),
            ...(!direction && sort ? { sort: driverSort(sort) } : {}),
            ...(skip > 0 ? { skip } : {})
          })
      ];
      // An index scan with a lower bound only ends before the highest key there is.
      if (direction === 1 && req.start?.kind === 'after') {
        parts.push(() => find({ $and: [selection, { _id: { $eq: new MaxKey() } }] }, {}));
      }
      const page = await readPage(inTurn(parts), req, facts.target, direction !== undefined);
      return { ...page, sortsInMemory: isSortedInMemory };
    },
    { signal, maxTimeMs: req.maxTimeMs }
  );
}

/** The documents of each cursor after those of the one before. A cursor is opened only when it is needed. */
async function* inTurn(cursors: readonly (() => FindCursor)[]): AsyncGenerator<unknown> {
  for (const open of cursors) {
    const cursor = open();
    try {
      yield* cursor;
    } finally {
      await cursor.close();
    }
  }
}

/**
 * Takes documents until the page is full. In `_id` order it never ends between two documents with the same `_id` (of
 * different shards), or the next page would lose the second.
 */
async function readPage(
  cursor: AsyncIterable<unknown>,
  { limit, start }: MongoFindPageRequest,
  target: MongoEditTarget,
  isIdOrder: boolean
): Promise<Pick<MongoFindPageResult, 'documents' | 'next'>> {
  const after = start?.kind === 'after' ? writeEjson(readEjson(start.idEjson)) : undefined;
  const documents: MongoPageDocument[] = [];
  let pageBytes = 0;
  let lastId: string | undefined;
  for await (const raw of cursor) {
    const bytes = raw as Uint8Array;
    const id = isIdOrder ? idText(bytes) : undefined;
    if (documents.length === 0 && id !== undefined && id === after) continue;
    const added = bytes.byteLength > MAX_PAGE_DOCUMENT_BYTES ? 0 : bytes.byteLength;
    const isFull =
      documents.length >= limit || (documents.length > 0 && pageBytes + added > MAX_PAGE_BYTES);
    if (isFull && (id === undefined || id !== lastId)) {
      const skipped = start?.kind === 'skip' ? start.skip : 0;
      const next: MongoPageStart =
        lastId === undefined
          ? { kind: 'skip', skip: skipped + documents.length }
          : { kind: 'after', idEjson: lastId };
      return { documents, next };
    }
    documents.push(pageDocument(bytes, target));
    pageBytes += added;
    lastId = id;
  }
  return { documents };
}

/** One document by its key, raw. */
export async function readRaw(
  client: MongoClient,
  run: MongoRun,
  { database, collection }: MongoCollectionTarget,
  lookup: { readonly filter: MongoObject; readonly collation: MongoObject },
  readPreference: ReadPreference = client.readPreference
): Promise<Uint8Array | undefined> {
  const [found] = await client
    .db(database)
    .collection(collection)
    .find(toBsonDocument(lookup.filter), {
      ...run.options(),
      raw: true,
      collation: collationOption(lookup.collation),
      limit: 1,
      readPreference
    })
    .toArray();
  return found as unknown as Uint8Array | undefined;
}

export function readDocument(
  adapter: MongoAdapter,
  req: MongoReadDocumentRequest,
  signal?: AbortSignal
): Promise<MongoReadDocumentResult> {
  return adapter.runStoppable(
    async (client, run) => {
      const { target } = await readCollectionFacts(client, run, adapter.server, req);
      const lookup = planDocumentLookup(target, readEjsonObject(req.keyEjson));
      if (lookup.kind === 'refused') throw mongoError('MONGO_REFUSED', lookup.reason);
      const bytes = await readRaw(client, run, req, lookup);
      return bytes ? { documentEjson: writeEjson(readBson(bytes)) } : {};
    },
    { signal }
  );
}

export function countDocuments(
  adapter: MongoAdapter,
  req: MongoCountRequest,
  signal?: AbortSignal
): Promise<MongoCountResult> {
  return adapter.runStoppable(
    async (client, run) => {
      const collection = client.db(req.database).collection(req.collection);
      const filter = objectOf(req.filterEjson);
      if (!filter) {
        const count = await collection.estimatedDocumentCount(run.options());
        return { count, isEstimate: true };
      }
      const collation = objectOf(req.collationEjson);
      assertAllowed(adapter, {
        kind: 'countDocuments',
        collection: req.collection,
        filter,
        options: collation ? mongoObject([['collation', collation]]) : EMPTY
      });
      const count = await collection.countDocuments(toBsonDocument(filter), {
        ...run.options(),
        ...(collation ? { collation: collationOption(collation) } : {})
      });
      return { count, isEstimate: false };
    },
    { signal, maxTimeMs: req.maxTimeMs }
  );
}

export function collectionInfo(
  adapter: MongoAdapter,
  req: MongoCollectionTarget,
  signal?: AbortSignal
): Promise<MongoCollectionInfo> {
  return adapter.runStoppable(
    async (client, run) => {
      const facts = await readCollectionFacts(client, run, adapter.server, req);
      const { collectionKind, capped, shardKey } = facts.target;
      return {
        kind: collectionKind,
        isCapped: capped === true,
        ...(shardKey ? { shardKey } : {}),
        ...(facts.editRefusal ? { editRefusal: facts.editRefusal } : {}),
        hasTransactions: adapter.server.hasTransactions,
        optionsEjson: writeEjson(facts.options)
      };
    },
    { signal }
  );
}
