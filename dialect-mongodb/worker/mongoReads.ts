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
import {
  documentKey,
  planDocumentLookup,
  type MongoEditTarget
} from '@ext/dialect-mongodb/shared/editPlan';
import { readExplainPlan } from '@ext/dialect-mongodb/shared/explainPlan';
import { readEjson, readEjsonObject, writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import { guardMongoCommand } from '@ext/dialect-mongodb/shared/mongoGuard';
import type { MongoCommand } from '@ext/dialect-mongodb/shared/mongoScript';
import {
  mongoObject,
  objectEntry,
  type MongoObject,
  type MongoValue
} from '@ext/dialect-mongodb/shared/mongoValue';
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
import { sortArgument } from './mongoArguments';
import {
  missingCollection,
  readCollectionFacts,
  type MongoCollectionFacts
} from './mongoCollection';
import { explainCommand, replyEntries } from './mongoCommandRunner';
import {
  idKey,
  idOrder,
  plannedIndex,
  skipSort,
  sortSource,
  type ListedIndex,
  type PageOrder,
  type SortSource
} from './mongoPaging';
import type { MongoRun } from './mongoRuns';

const MEGABYTE = 1024 * 1024;
export const MAX_PAGE_BYTES = 8 * MEGABYTE;
/** A larger document is sent as a stub. */
export const MAX_PAGE_DOCUMENT_BYTES = MEGABYTE;
/** What is read for a page, with the documents that are only sent as stubs. */
const MAX_PAGE_READ_BYTES = 64 * MEGABYTE;

const EMPTY = mongoObject();

function objectOf(ejson: string | undefined): MongoObject | undefined {
  return ejson === undefined ? undefined : readEjsonObject(ejson);
}

/** What the user typed may carry JavaScript for the server, which a read-only connection does not run. */
function assertAllowed(adapter: MongoAdapter, command: MongoCommand): void {
  const { refusal, readOnlyRefusal } = guardMongoCommand(command);
  if (refusal) throw mongoError('MONGO_REFUSED', refusal);
  if (adapter.isReadOnly && readOnlyRefusal) throw mongoError('MONGO_READ_ONLY', readOnlyRefusal);
}

/** The key of a document too large to send: `_id` and the shard key's fields, read past everything else. */
function stubKey(bytes: Uint8Array, target: MongoEditTarget, isProjected: boolean): MongoObject {
  const names = ['_id', ...(target.shardKey ?? []).map(field => field.split('.')[0])];
  const found = readBsonFields(bytes, new Set(names));
  // The projection may have left out a field that the document does have.
  return isProjected ? found : documentKey(target, found);
}

function pageDocument(
  bytes: Uint8Array,
  target: MongoEditTarget,
  isProjected: boolean
): MongoPageDocument {
  const byteLength = bytes.byteLength;
  if (byteLength > MAX_PAGE_DOCUMENT_BYTES) {
    return { kind: 'stub', keyEjson: writeEjson(stubKey(bytes, target, isProjected)), byteLength };
  }
  return { kind: 'document', documentEjson: writeEjson(readBson(bytes)), byteLength };
}

function idOf(bytes: Uint8Array): MongoValue | undefined {
  return objectEntry(readBsonFields(bytes, new Set(['_id'])), '_id');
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
    const name = objectEntry(index, 'name');
    return {
      name: name?.kind === 'string' ? name.value : '',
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

function timeFieldOf({ options }: MongoCollectionFacts): string | undefined {
  const series = objectEntry(options, 'timeseries');
  const field = series?.kind === 'object' ? objectEntry(series, 'timeField') : undefined;
  return field?.kind === 'string' ? field.value : undefined;
}

/** Where to start in `_id` order: `min` takes the last document of the previous page with it, `max` does not. */
function startBound(direction: 1 | -1, start: MongoPageStart | undefined): FindOptions {
  if (start?.kind !== 'after') return {};
  const bound = { _id: toBson(readEjson(start.idEjson)) };
  return { hint: { _id: 1 }, ...(direction === 1 ? { min: bound } : { max: bound }) };
}

async function sourceOfSort(
  client: MongoClient,
  run: MongoRun,
  req: MongoFindPageRequest,
  order: PageOrder
): Promise<SortSource> {
  const { filter = EMPTY, sort = EMPTY, collation } = order;
  const indexes = await listIndexes(client, run, req);
  const source = sortSource(indexes, order, req.start);
  const isFirstPage = req.start?.kind !== 'skip' || source.hasNewOrder;
  if (!source.hint || !isFirstPage || filter.entries.length === 0) return source;
  const options = mongoObject([
    ['sort', sort],
    ...(collation ? [['collation', collation] as const] : []),
    ['limit', { kind: 'int', text: String(req.limit) }]
  ]);
  const command = { kind: 'find', collection: req.collection, filter, options } as const;
  const sorted = { ...source, hint: undefined, needsId: true };
  try {
    const reply = await explainCommand(command, 'queryPlanner', client.db(req.database), run);
    const planned = plannedIndex(readExplainPlan(mongoObject(replyEntries(reply))));
    if (planned === undefined) return sorted;
    // As the next page will look for it: one that does not suit in its eyes is no use to it.
    const { hint } = sortSource(indexes, order, { kind: 'skip', skip: 0, index: planned });
    return hint === undefined ? sorted : { ...source, hint };
  } catch (err) {
    // A server that explains nothing can still sort.
    if (!(err instanceof MongoServerError)) throw err;
    run.options();
    return sorted;
  }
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
      const ownCollation = effectiveCollation(collation, facts);
      // Texts that this collation holds to be equal could not be told apart where an _id repeats.
      const canGoOnFromId = facts.hasIdIndex && !(facts.idsMayRepeat && ownCollation);
      const direction = idOrder(query, canGoOnFromId);
      if (req.start?.kind === 'after' && !direction) {
        throw mongoError('MONGO_REFUSED', 'This query cannot go on from a document. Start again.');
      }
      const { collectionKind } = facts.target;
      const isFromIndex = !direction && sort && collectionKind === 'collection';
      const source: SortSource = isFromIndex
        ? await sourceOfSort(client, run, req, { ...query, collation: ownCollation })
        : { needsId: false, sortsInMemory: false, hasNewOrder: false };
      const start = source.hasNewOrder ? undefined : req.start;
      const countedSort =
        direction === undefined
          ? skipSort(query, {
              kind: collectionKind,
              hasIdIndex: facts.hasIdIndex,
              isSharded: adapter.server.isSharded,
              timeField: timeFieldOf(facts),
              needsId: source.needsId
            })
          : undefined;
      const skip = start?.kind === 'skip' ? start.skip : 0;
      // One more tells whether there is a next page, and one is the last document of the previous one.
      const wanted = req.limit + 2;
      const collectionToRead = client.db(req.database).collection(req.collection);
      const find = (selection: Document, extra: FindOptions) =>
        collectionToRead.find(selection, {
          ...run.options(),
          raw: true,
          ...(projection ? { projection: toBsonDocument(projection) } : {}),
          ...(collation ? { collation: collationOption(collation) } : {}),
          // In _id order a page takes in all documents with the same _id, however many shards have one.
          ...(direction && facts.idsMayRepeat ? { batchSize: wanted } : { limit: wanted }),
          ...extra
        });
      const selection = toBsonDocument(filter);
      const parts = [
        () =>
          find(selection, {
            ...(direction ? { sort: { _id: direction }, ...startBound(direction, req.start) } : {}),
            ...(countedSort ? { sort: sortArgument(countedSort) } : {}),
            ...(source.hint ? { hint: source.hint } : {}),
            ...(skip > 0 ? { skip } : {})
          })
      ];
      // An index scan with a lower bound only ends before the highest key there is.
      if (direction === 1 && req.start?.kind === 'after') {
        parts.push(() => find({ $and: [selection, { _id: { $eq: new MaxKey() } }] }, {}));
      }
      const { documents, next } = await readPage(
        inTurn(parts),
        { ...req, start },
        facts.target,
        direction !== undefined
      );
      const missing =
        documents.length === 0 ? await missingCollection(client, run, req, facts) : undefined;
      return {
        documents,
        next: next?.kind === 'skip' && source.hint ? { ...next, index: source.hint } : next,
        sortsInMemory: source.sortsInMemory,
        ...(source.hasNewOrder ? { isFirstPageAgain: true } : {}),
        ...(missing === undefined ? {} : { missing })
      };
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
  { limit, start, projectionEjson }: MongoFindPageRequest,
  target: MongoEditTarget,
  isIdOrder: boolean
): Promise<Pick<MongoFindPageResult, 'documents' | 'next'>> {
  const after = start?.kind === 'after' ? idKey(readEjson(start.idEjson)) : undefined;
  const documents: MongoPageDocument[] = [];
  let pageBytes = 0;
  let readBytes = 0;
  let last: { readonly id: MongoValue; readonly key: string } | undefined;
  for await (const raw of cursor) {
    const bytes = raw as Uint8Array;
    const id = isIdOrder ? idOf(bytes) : undefined;
    const current = id && { id, key: idKey(id) };
    if (documents.length === 0 && current && current.key === after) continue;
    const added = bytes.byteLength > MAX_PAGE_DOCUMENT_BYTES ? 0 : bytes.byteLength;
    const isFull =
      documents.length >= limit ||
      (documents.length > 0 &&
        (pageBytes + added > MAX_PAGE_BYTES || readBytes + bytes.byteLength > MAX_PAGE_READ_BYTES));
    if (isFull && (!current || current.key !== last?.key)) {
      const skipped = start?.kind === 'skip' ? start.skip : 0;
      const next: MongoPageStart = last
        ? { kind: 'after', idEjson: writeEjson(last.id) }
        : { kind: 'skip', skip: skipped + documents.length };
      return { documents, next };
    }
    documents.push(pageDocument(bytes, target, projectionEjson !== undefined));
    pageBytes += added;
    readBytes += bytes.byteLength;
    last = current;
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
  const [found] = await findRaw(client, run, { database, collection }, lookup, 1, readPreference);
  return found;
}

async function findRaw(
  client: MongoClient,
  run: MongoRun,
  { database, collection }: MongoCollectionTarget,
  lookup: { readonly filter: MongoObject; readonly collation: MongoObject },
  limit: number,
  readPreference = client.readPreference
): Promise<Uint8Array[]> {
  const found = await client
    .db(database)
    .collection(collection)
    .find(toBsonDocument(lookup.filter), {
      ...run.options(),
      raw: true,
      collation: collationOption(lookup.collation),
      limit,
      readPreference
    })
    .toArray();
  return found as unknown as Uint8Array[];
}

export function readDocument(
  adapter: MongoAdapter,
  req: MongoReadDocumentRequest,
  signal?: AbortSignal
): Promise<MongoReadDocumentResult> {
  return adapter.runStoppable(
    async (client, run) => {
      const { target, idsMayRepeat } = await readCollectionFacts(client, run, adapter.server, req);
      const lookup = planDocumentLookup(target, readEjsonObject(req.keyEjson));
      if (lookup.kind === 'refused') throw mongoError('MONGO_REFUSED', lookup.reason);
      const [bytes, another] = await findRaw(client, run, req, lookup, 2);
      if (another && idsMayRepeat) {
        throw mongoError(
          'MONGO_REFUSED',
          'Several shards have a document with this _id, and your user cannot see the shard key that tells them apart. Ask for read access to the database "config".'
        );
      }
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
        ...(facts.insertRefusal ? { insertRefusal: facts.insertRefusal } : {}),
        hasTransactions: adapter.server.hasTransactions,
        ...(adapter.asksFirst ? {} : { runsUnasked: true }),
        optionsEjson: writeEjson(facts.options)
      };
    },
    { signal }
  );
}
