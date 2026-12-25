// ──────────────────────────────────────────────
// mongoCommandRunner.ts: runs one parsed `MongoCommand` with driver calls. It gets data, never text, and applies no
// policy: whoever calls it has asked the guard first.
// ──────────────────────────────────────────────

import {
  MongoServerError,
  ObjectId,
  type AbstractCursor,
  type AggregationCursor,
  type ClientSession,
  type Collection,
  type Db,
  type Document,
  type MongoClient
} from 'mongodb';
import { guardMongoCommand, mongoError } from '@ext/dialect-mongodb/shared';
import { bsonByteLength } from '@ext/dialect-mongodb/shared/bsonSize';
import {
  COMMAND_OPTIONS,
  type MongoCommand,
  type MongoCommandKind,
  type MongoCommandOf,
  type MongoExplainableCommand,
  type MongoExplainVerbosity
} from '@ext/dialect-mongodb/shared/mongoScript';
import {
  mongoArray,
  mongoObject,
  mongoString,
  objectEntry,
  type MongoEntry,
  type MongoObject,
  type MongoValue
} from '@ext/dialect-mongodb/shared/mongoValue';
import { toBson, toBsonDocument } from './bsonWriter';
import {
  bulkOperation,
  pipelineStages,
  plainDocument,
  sortArgument,
  updateArgument
} from './mongoArguments';
import {
  countValue,
  RAW_DOCUMENTS,
  RAW_READ,
  replyDocument,
  replyNumber,
  replyValue
} from './mongoReplies';
import type { MongoRun, MongoRunCallOptions } from './mongoRuns';

export interface MongoCommandContext {
  readonly client: MongoClient;
  readonly database: string;
  readonly run: MongoRun;
  /** Reading stops here and the cursor is closed. */
  readonly rowCap: number;
  /** Reading stops here too: what is read is held in memory. */
  readonly byteCap: number;
}

export interface MongoCommandOutcome {
  readonly documents: readonly MongoObject[];
  readonly affectedRows?: number;
  /** There was more to read than the caps allow. */
  readonly truncated?: boolean;
  readonly messages?: readonly string[];
}

/** The command's own options with JavaScript values where the driver expects them. */
function driverOptions(command: MongoCommand): Document {
  if (!('options' in command)) return {};
  const types: Readonly<Record<string, string>> = COMMAND_OPTIONS[command.kind];
  return Object.fromEntries(
    command.options.entries.map(([name, value]) => [name, optionValue(name, types[name], value)])
  );
}

function optionValue(name: string, type: string | undefined, value: MongoValue): unknown {
  if (type === 'count' && 'text' in value) return Number(value.text);
  // The driver reads these itself, so numbers in them must be JavaScript numbers.
  if (name === 'writeConcern') return plainNumbers(value);
  if (name === 'hint' && value.kind === 'object') return hintDocument(value);
  if (name === 'sort' && value.kind === 'object') return sortArgument(value);
  return toBson(value);
}

/** The driver copies a hint field by field, and a JavaScript object puts numbers first. */
function hintDocument(keys: MongoObject): Document {
  if (keys.entries.some(([name]) => /^\d+$/.test(name))) {
    throw mongoError(
      'MONGO_UNSUPPORTED',
      'Give the index by its name: its key pattern has a number as a field name.'
    );
  }
  return plainDocument(keys);
}

function plainNumbers(value: MongoValue): unknown {
  if (value.kind === 'object') {
    return Object.fromEntries(value.entries.map(([key, child]) => [key, plainNumbers(child)]));
  }
  if (value.kind === 'int' || value.kind === 'long' || value.kind === 'double') {
    return Number(value.text);
  }
  return toBson(value);
}

export async function runMongoCommand(
  command: MongoCommandOf<MongoCommandKind>,
  context: MongoCommandContext
): Promise<MongoCommandOutcome> {
  const db = context.client.db(context.database);
  assertEnds(command);
  switch (command.kind) {
    case 'find':
    case 'aggregate':
      return noted(
        await readCursor(openCursor(command, db, context), command, context),
        command,
        db,
        context.run
      );
    case 'explain':
      return reply(await explainCommand(command.command, command.verbosity, db, context.run));
    case 'runCommand':
      return runServerCommand(command, db, context);
    case 'adminCommand':
      return runServerCommand(command, context.client.db('admin'), context);
    case 'getCollectionNames':
    case 'getCollectionInfos':
    case 'dropDatabase':
    case 'createCollection':
    case 'createView':
    case 'killOp':
      return runOnDatabase(command, db, context);
    default:
      return runOnCollection(command, db.collection(command.collection), db, context);
  }
}

/** A change stream waits for the next change for ever, so it has no result to show. */
function assertEnds(command: MongoCommand): void {
  if (command.kind !== 'aggregate') return;
  const [first] = command.pipeline.items;
  if (first?.kind === 'object' && objectEntry(first, '$changeStream')) {
    throw mongoError('MONGO_UNSUPPORTED', 'A change stream never ends, so it cannot run here.');
  }
}

// ── Reading ──

function openCursor(
  command: MongoCommandOf<'find' | 'aggregate'>,
  db: Db,
  context: MongoCommandContext
): AbstractCursor<Document> {
  const options = { ...context.run.options(), ...driverOptions(command), ...RAW_DOCUMENTS };
  if (command.kind === 'find') {
    const asked = Number((options as { limit?: number }).limit ?? 0);
    // One more than the cap tells whether there was more. A limit of 0 means none.
    const limit = asked > 0 ? Math.min(asked, context.rowCap + 1) : context.rowCap + 1;
    return db.collection(command.collection).find(toBsonDocument(command.filter), {
      ...options,
      limit
    });
  }
  return openAggregate(command, db, options);
}

function openAggregate(
  command: MongoCommandOf<'aggregate'>,
  db: Db,
  options: Document
): AggregationCursor<Document> {
  const pipeline = pipelineStages(command.pipeline.items);
  return command.collection === undefined
    ? db.aggregate(pipeline, options)
    : db.collection(command.collection).aggregate(pipeline, options);
}

/** `$out` and `$merge` answer with no documents, which would look like an empty result. */
function writtenTo(command: MongoCommand): string[] {
  if (command.kind !== 'aggregate') return [];
  const last = command.pipeline.items.at(-1);
  const stage = last?.kind === 'object' ? last.entries[0]?.[0] : undefined;
  return stage === '$out' || stage === '$merge' ? [`${stage} has written the result.`] : [];
}

async function readCursor(
  cursor: AbstractCursor<Document>,
  command: MongoCommand,
  { rowCap, byteCap }: MongoCommandContext
): Promise<MongoCommandOutcome> {
  const documents: MongoObject[] = [];
  let bytes = 0;
  let truncated = false;
  try {
    for (let next = await cursor.next(); next; next = await cursor.next()) {
      if (documents.length >= rowCap || bytes >= byteCap) {
        truncated = true;
        break;
      }
      const document = replyDocument(next);
      bytes += bsonByteLength(document);
      documents.push(document);
    }
  } finally {
    await cursor.close();
  }
  return {
    documents,
    ...(truncated ? { truncated, messages: [cutMessage(documents.length)] } : {}),
    ...(truncated ? {} : { messages: writtenTo(command) })
  };
}

/** Without documents the result says why: a name that was mistyped looks like a filter that matches nothing. */
async function noted(
  outcome: MongoCommandOutcome,
  command: MongoCommandOf<'find' | 'aggregate' | 'findOne'>,
  db: Db,
  run: MongoRun
): Promise<MongoCommandOutcome> {
  if (outcome.documents.length > 0 || outcome.messages?.length) return outcome;
  const { collection } = command;
  const isMissing = collection !== undefined && (await isUnknown(collection, db, run));
  const nothing = command.kind === 'aggregate' ? 'The pipeline gave no documents.' : NO_MATCH;
  return {
    ...outcome,
    messages: [
      isMissing ? `There is no collection "${collection}" in ${db.databaseName}.` : nothing
    ]
  };
}

const NO_MATCH = 'No document matches.';

async function isUnknown(collection: string, db: Db, run: MongoRun): Promise<boolean> {
  const options = { ...run.options(), nameOnly: true, authorizedCollections: true } as const;
  try {
    return (await db.listCollections({ name: collection }, options).toArray()).length === 0;
  } catch (err) {
    // The read itself has worked, so a user who may not list collections still gets its result.
    if (err instanceof MongoServerError) return false;
    throw err;
  }
}

function cutMessage(count: number): string {
  return `Only the first ${count.toLocaleString('en-US')} documents were read. Narrow the query to see others.`;
}

export async function explainCommand(
  command: MongoExplainableCommand,
  verbosity: MongoExplainVerbosity,
  db: Db,
  run: MongoRun
): Promise<Document> {
  let answer: Document;
  try {
    answer = await sendExplain(command, verbosity, db, run);
  } catch (err) {
    throw explainFailure(err);
  }
  // The server answers a killed explain with a plan that has failed. This throws when the run was stopped.
  run.options();
  return answer;
}

/** A router that gives up on its shards repeats the whole command, with its values and the shard's address. */
function explainFailure(err: unknown): unknown {
  if (!(err instanceof MongoServerError) || !/ timed out, deadline was /.test(err.message)) {
    return err;
  }
  err.message = 'The query took longer than its time limit, so the server ended it.';
  return err;
}

function sendExplain(
  command: MongoExplainableCommand,
  verbosity: MongoExplainVerbosity,
  db: Db,
  run: MongoRun
): Promise<Document> {
  const options: Document = { ...run.options(), ...driverOptions(command), ...RAW_READ };
  // The server heeds the time limit of the explain, not that of the command in it.
  const { maxTimeMS } = options;
  const explain = { verbosity, ...(maxTimeMS === undefined ? {} : { maxTimeMS }) };
  switch (command.kind) {
    case 'find':
      return db
        .collection(command.collection)
        .find(toBsonDocument(command.filter), options)
        .explain(explain);
    case 'aggregate':
      return openAggregate(command, db, options).explain(explain);
    case 'countDocuments': {
      const { skip, limit, ...rest } = options;
      const pipeline: Document[] = [
        { $match: toBsonDocument(command.filter) },
        ...(skip ? [{ $skip: skip }] : []),
        ...(limit ? [{ $limit: limit }] : []),
        { $group: { _id: 1, n: { $sum: 1 } } }
      ];
      return db.collection(command.collection).aggregate(pipeline, rest).explain(explain);
    }
    case 'distinct':
      // With `explain` the driver answers with the plan, which its types do not say.
      return db
        .collection(command.collection)
        .distinct(command.field, toBsonDocument(command.filter), {
          ...options,
          explain
        }) as Promise<Document>;
    default:
      return command satisfies never;
  }
}

// ── Commands sent as a document ──

/** The cluster's clock in every reply, which says nothing about the command. */
const REPLY_NOISE: ReadonlySet<string> = new Set(['$clusterTime', 'operationTime']);

/** What the server says about the command itself. */
export function replyEntries(document: Document): readonly MongoEntry[] {
  return replyDocument(document).entries.filter(([name]) => !REPLY_NOISE.has(name));
}

function reply(document: Document): MongoCommandOutcome {
  return fieldRows(replyEntries(document));
}

/** One row per entry. */
function fieldRows(entries: readonly MongoEntry[]): MongoCommandOutcome {
  return {
    documents: entries.map(([name, value]) =>
      mongoObject([
        ['field', mongoString(name)],
        ['value', value]
      ])
    )
  };
}

async function runServerCommand(
  command: MongoCommandOf<'runCommand' | 'adminCommand'>,
  db: Db,
  context: MongoCommandContext
): Promise<MongoCommandOutcome> {
  const { session, comment, maxTimeMS } = context.run.options();
  const isRead = guardMongoCommand(command).access === 'read';
  // The driver adds nothing to a command but its session.
  const sent = withDefaults(command.command, {
    comment: mongoString(comment),
    ...(maxTimeMS === undefined ? {} : { maxTimeMS: { kind: 'int', text: String(maxTimeMS) } })
  });
  const answer = await db.command(plainDocument(sent), {
    session,
    // The driver sends a command to the primary unless told otherwise.
    ...(isRead ? { readPreference: context.client.readPreference } : {}),
    ...RAW_READ
  });
  const document = replyDocument(answer);
  const cursor = objectEntry(document, 'cursor');
  const batch = cursor?.kind === 'object' ? objectEntry(cursor, 'firstBatch') : undefined;
  if (cursor?.kind !== 'object' || batch?.kind !== 'array') return reply(answer);
  const hasMore = await closeServerCursor(cursor, db, session);
  return {
    documents: batch.items.filter(item => item.kind === 'object'),
    ...(hasMore
      ? { truncated: true, messages: ['The command answers in batches. This is the first one.'] }
      : {})
  };
}

function withDefaults(
  document: MongoObject,
  defaults: Readonly<Record<string, MongoValue>>
): MongoObject {
  const missing = Object.entries(defaults).filter(([name]) => !objectEntry(document, name));
  return mongoObject([...document.entries, ...missing]);
}

/** A command that opens a cursor leaves it on the server; only its first batch is shown. */
async function closeServerCursor(
  cursor: MongoObject,
  db: Db,
  session: ClientSession
): Promise<boolean> {
  const id = objectEntry(cursor, 'id');
  const namespace = objectEntry(cursor, 'ns');
  if (id?.kind !== 'long' || id.text === '0' || namespace?.kind !== 'string') return false;
  const collection = namespace.value.slice(namespace.value.indexOf('.') + 1);
  await db.command({ killCursors: collection, cursors: [toBson(id)] }, { session });
  return true;
}

// ── The database ──

type DatabaseCommand = MongoCommandOf<
  | 'getCollectionNames'
  | 'getCollectionInfos'
  | 'dropDatabase'
  | 'createCollection'
  | 'createView'
  | 'killOp'
>;

async function runOnDatabase(
  command: DatabaseCommand,
  db: Db,
  context: MongoCommandContext
): Promise<MongoCommandOutcome> {
  const run = context.run.options();
  switch (command.kind) {
    case 'getCollectionNames': {
      const options = { ...run, nameOnly: true, authorizedCollections: true } as const;
      const names = (await db.listCollections({}, options).toArray()).map(({ name }) => name);
      return {
        documents: names.sort().map(name => mongoObject([['name', mongoString(name)]]))
      };
    }
    case 'getCollectionInfos': {
      const filter = toBsonDocument(command.filter);
      const options = { ...run, ...driverOptions(command), ...RAW_DOCUMENTS };
      return readCursor(db.listCollections(filter, options), command, context);
    }
    case 'dropDatabase':
      await db.dropDatabase(run);
      return done('dropped', db.databaseName);
    case 'createCollection':
      await db.createCollection(command.collection, { ...run, ...driverOptions(command) });
      return done('created', command.collection);
    case 'createView':
      await db.createCollection(command.collection, {
        ...run,
        ...driverOptions(command),
        viewOn: command.source,
        pipeline: pipelineStages(command.pipeline.items)
      });
      return done('created', command.collection);
    case 'killOp': {
      const op = toBson(command.opId);
      return reply(await db.admin().command({ killOp: 1, op }, { ...RAW_READ, ...run }));
    }
    default:
      return command satisfies never;
  }
}

function done(what: string, name: string): MongoCommandOutcome {
  return fieldRows([[what, mongoString(name)]]);
}

// ── Collections ──

type CollectionCommand = MongoCommandOf<
  Exclude<
    MongoCommandKind,
    DatabaseCommand['kind'] | 'find' | 'aggregate' | 'explain' | 'runCommand' | 'adminCommand'
  >
>;

async function runOnCollection(
  command: CollectionCommand,
  collection: Collection,
  db: Db,
  context: MongoCommandContext
): Promise<MongoCommandOutcome> {
  const run = context.run.options();
  const options = { ...run, ...driverOptions(command) };
  switch (command.kind) {
    case 'findOne': {
      const filter = toBsonDocument(command.filter);
      const found = await collection.findOne(filter, { ...options, ...RAW_DOCUMENTS });
      return noted({ documents: found ? [replyDocument(found)] : [] }, command, db, context.run);
    }
    case 'countDocuments':
      return count(await collection.countDocuments(toBsonDocument(command.filter), options));
    case 'estimatedDocumentCount':
      return count(await collection.estimatedDocumentCount(options));
    case 'distinct': {
      const filter = toBsonDocument(command.filter);
      const read = { ...options, ...RAW_READ };
      return distinctValues(await collection.distinct(command.field, filter, read), context.rowCap);
    }
    case 'getIndexes':
      return readCursor(collection.listIndexes({ ...options, ...RAW_DOCUMENTS }), command, context);
    case 'createIndex':
      return done(
        'createdIndex',
        await collection.createIndex(toBsonDocument(command.keys), options)
      );
    case 'createIndexes': {
      // The driver takes the options of each index with its keys, and those of the call apart.
      const own = driverOptions(command);
      const specs = command.keys.items.map(key => ({
        ...own,
        key: toBson(key) as Document
      }));
      const names = await collection.createIndexes(specs as never, run);
      return fieldRows(names.map((name): MongoEntry => ['createdIndex', mongoString(name)]));
    }
    case 'drop':
      return done((await collection.drop(options)) ? 'dropped' : 'notFound', command.collection);
    case 'renameCollection':
      await collection.rename(command.to, { ...options, dropTarget: command.dropTarget });
      return done('renamed', command.to);
    case 'dropIndex':
    case 'dropIndexes':
    case 'hideIndex':
    case 'unhideIndex':
      return changeIndexes(command, db, run);
    default:
      return write(command, collection, options);
  }
}

function count(value: number): MongoCommandOutcome {
  return { documents: [mongoObject([['count', countValue(value)]])] };
}

function distinctValues(values: readonly unknown[], rowCap: number): MongoCommandOutcome {
  const shown = values.slice(0, rowCap);
  return {
    documents: shown.map(value => mongoObject([['value', replyValue(value)]])),
    ...(values.length > rowCap
      ? {
          truncated: true,
          messages: [`Only the first ${shown.length} of ${values.length} values are shown.`]
        }
      : {})
  };
}

async function changeIndexes(
  command: MongoCommandOf<'dropIndex' | 'dropIndexes' | 'hideIndex' | 'unhideIndex'>,
  db: Db,
  { session, comment }: MongoRunCallOptions
): Promise<MongoCommandOutcome> {
  const options = { session, ...RAW_READ };
  if (command.kind === 'dropIndex' || command.kind === 'dropIndexes') {
    const target = command.kind === 'dropIndex' ? command.index : command.indexes;
    if (command.kind === 'dropIndex' && target?.kind === 'string' && target.value === '*') {
      throw mongoError('MONGO_UNSUPPORTED', 'Use dropIndexes() to drop every index.');
    }
    const index = target ? toBson(target) : '*';
    return reply(await db.command({ dropIndexes: command.collection, index, comment }, options));
  }
  const named = command.index.kind === 'string' ? 'name' : 'keyPattern';
  const index = { [named]: toBson(command.index), hidden: command.kind === 'hideIndex' };
  return reply(await db.command({ collMod: command.collection, index, comment }, options));
}

// ── Writes ──

type WriteCommand = MongoCommandOf<
  Exclude<
    CollectionCommand['kind'],
    | 'findOne'
    | 'countDocuments'
    | 'estimatedDocumentCount'
    | 'distinct'
    | 'getIndexes'
    | 'createIndex'
    | 'createIndexes'
    | 'drop'
    | 'renameCollection'
    | 'dropIndex'
    | 'dropIndexes'
    | 'hideIndex'
    | 'unhideIndex'
  >
>;

async function write(
  command: WriteCommand,
  collection: Collection,
  options: Document
): Promise<MongoCommandOutcome> {
  switch (command.kind) {
    case 'insertOne': {
      const document = withId(command.document);
      await collection.insertOne(toBsonDocument(document), options);
      return writeResult({ insertedCount: 1 }, 1, [['insertedId', idOf(document)]]);
    }
    case 'insertMany': {
      const documents = command.documents.items.map(item =>
        item.kind === 'object' ? withId(item) : mongoObject()
      );
      const { insertedCount } = await collection.insertMany(documents.map(toBsonDocument), options);
      return writeResult({ insertedCount }, insertedCount, [
        ['insertedIds', mongoArray(documents.map(idOf))]
      ]);
    }
    case 'updateOne':
    case 'updateMany': {
      const filter = toBsonDocument(command.filter);
      const update = updateArgument(command.update);
      return updateResult(await collection[command.kind](filter, update, options));
    }
    case 'replaceOne':
      return updateResult(
        await collection.replaceOne(
          toBsonDocument(command.filter),
          toBsonDocument(command.replacement),
          options
        )
      );
    case 'deleteOne':
    case 'deleteMany': {
      const filter = toBsonDocument(command.filter);
      const { deletedCount } = await collection[command.kind](filter, options);
      return writeResult({ deletedCount }, deletedCount);
    }
    case 'bulkWrite': {
      const operations = command.operations.items.map(bulkOperation) as never[];
      const result = await collection.bulkWrite(operations, options);
      const { insertedCount, matchedCount, modifiedCount, deletedCount, upsertedCount } = result;
      return writeResult(
        { insertedCount, matchedCount, modifiedCount, deletedCount, upsertedCount },
        insertedCount + modifiedCount + deletedCount + upsertedCount
      );
    }
    case 'findOneAndUpdate':
    case 'findOneAndReplace':
    case 'findOneAndDelete':
      return findAndWrite(command, collection, { ...options, ...RAW_READ });
    default:
      return command satisfies never;
  }
}

async function findAndWrite(
  command: MongoCommandOf<'findOneAndUpdate' | 'findOneAndReplace' | 'findOneAndDelete'>,
  collection: Collection,
  options: Document
): Promise<MongoCommandOutcome> {
  const filter = toBsonDocument(command.filter);
  const withMetadata = { ...options, includeResultMetadata: true as const };
  const result =
    command.kind === 'findOneAndDelete'
      ? await collection.findOneAndDelete(filter, withMetadata)
      : command.kind === 'findOneAndReplace'
        ? await collection.findOneAndReplace(
            filter,
            toBsonDocument(command.replacement),
            withMetadata
          )
        : await collection.findOneAndUpdate(filter, updateArgument(command.update), withMetadata);
  const affectedRows = replyNumber(result.lastErrorObject, 'n') ?? 0;
  if (result.value) return { documents: [replyDocument(result.value)], affectedRows };
  const message = affectedRows > 0 ? 'A new document was inserted.' : 'No document matches.';
  return { documents: [], affectedRows, messages: [message] };
}

function updateResult(result: {
  matchedCount: number;
  modifiedCount: number;
  upsertedCount: number;
  upsertedId: unknown;
}): MongoCommandOutcome {
  const { matchedCount, modifiedCount, upsertedCount, upsertedId } = result;
  return writeResult(
    { matchedCount, modifiedCount, upsertedCount },
    modifiedCount + upsertedCount,
    upsertedCount > 0 ? [['upsertedId', replyValue(upsertedId)]] : []
  );
}

function writeResult(
  counts: Readonly<Record<string, number>>,
  affectedRows: number,
  more: readonly MongoEntry[] = []
): MongoCommandOutcome {
  const entries = Object.entries(counts).map(([name, value]): MongoEntry => [
    name,
    countValue(value)
  ]);
  return {
    documents: [mongoObject([...entries, ...more])],
    affectedRows,
    messages: [countsText(counts)]
  };
}

/** `{ matchedCount: 1, modifiedCount: 0, upsertedCount: 0 }` as "1 matched, 0 modified". */
function countsText(counts: Readonly<Record<string, number>>): string {
  const shown = Object.entries(counts).filter(
    ([name, value]) => value > 0 || (name === 'modifiedCount' && counts.matchedCount > 0)
  );
  if (shown.length === 0) return 'Nothing matched.';
  return shown
    .map(([name, value]) => `${value.toLocaleString('en-US')} ${name.replace(/Count$/, '')}`)
    .join(', ');
}

/** With the `_id` first, as the server stores it. Made here, so that the result can name it. */
function withId(document: MongoObject): MongoObject {
  if (objectEntry(document, '_id')) return document;
  const id: MongoValue = { kind: 'objectId', hex: new ObjectId().toHexString() };
  return mongoObject([['_id', id], ...document.entries]);
}

function idOf(document: MongoObject): MongoValue {
  return objectEntry(document, '_id') ?? { kind: 'null' };
}
