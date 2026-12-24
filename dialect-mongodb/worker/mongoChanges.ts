// ──────────────────────────────────────────────
// mongoChanges.ts: watches a collection or database for changes, until the window closes the stream.
//
// The driver goes on by itself after a short loss of the connection. When it gives up, this starts again from the last
// position, for as long as someone watches. Each start is a run of its own, so closing the stream ends it on the server.
// ──────────────────────────────────────────────

import {
  BSON,
  MongoError,
  MongoServerError,
  type ChangeStream,
  type ChangeStreamOptions,
  type Document,
  type MongoClient,
  type ResumeToken
} from 'mongodb';
import type {
  DialectStreamCleanup,
  DialectStreamContext,
  DialectStreamSink
} from '@host/worker/dialect';
import { log as rootLog } from '@host/worker/log';
import {
  changesFilterVerdict,
  type MongoChange,
  type MongoChangeKind,
  type MongoChangePart,
  type MongoChangesItem,
  type MongoChangesRequest
} from '@ext/dialect-mongodb/shared/changes';
import { mongoError, normalizeMongoError } from '@ext/dialect-mongodb/shared/mongoErrors';
import { readEjsonObject, writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import { objectEntry, type MongoObject } from '@ext/dialect-mongodb/shared/mongoValue';
import { sleep } from '@shared/utils/async';
import { errorCode } from '@shared/utils/errors';
import type { MongoAdapter } from './MongoAdapter';
import { readBson } from './bsonReader';
import { toBsonDocument } from './bsonWriter';
import type { MongoRun } from './mongoRuns';
import { isDisconnected, isStopped } from './mongoWriteErrors';

const log = rootLog.child('mongo-changes');

/** A larger part of a change is not sent: a busy collection would fill the window's memory. */
const MAX_PART_LENGTH = 256 * 1024;
/** The server answers at least once a second, with or without a change. */
const SILENCE_MS = 5_000;
/** An old position can fall out of what the server keeps, so a quiet stream reports a fresh one. */
const POSITION_MS = 30_000;
const RETRY_MS = [500, 1_000, 2_000, 5_000] as const;
/** The first server that can give a document as it was before a change. */
const BEFORE_IMAGES_VERSION = 6;

const OPERATIONS: Readonly<Record<MongoChangeKind, readonly string[]>> = {
  insert: ['insert'],
  update: ['update', 'replace'],
  delete: ['delete']
};

type ChangesSink = DialectStreamSink<MongoChangesItem>;

export function openChanges(
  adapter: MongoAdapter,
  req: MongoChangesRequest,
  sink: ChangesSink,
  { signal }: DialectStreamContext
): DialectStreamCleanup {
  void watch(adapter, req, sink, signal).catch(err => {
    if (!signal.aborted) sink.fail(err);
    // The window hears nothing any more.
    else if (!isStopped(err))
      log.warn('a change stream may not have ended', { code: errorCode(err) });
  });
  // Aborting `signal` ends it. Waiting here would hold up a disconnect while the server does not answer.
  return () => undefined;
}

async function watch(
  adapter: MongoAdapter,
  req: MongoChangesRequest,
  sink: ChangesSink,
  signal: AbortSignal
): Promise<void> {
  if (!adapter.server.hasTransactions) {
    throw mongoError(
      'MONGO_NO_CHANGE_STREAMS',
      'A standalone server has no change streams. They need a replica set or a sharded cluster.'
    );
  }
  const filter = req.filterEjson === undefined ? undefined : readEjsonObject(req.filterEjson);
  if (filter) {
    const { refusal, readOnlyRefusal } = changesFilterVerdict(filter);
    if (refusal) throw mongoError('MONGO_REFUSED', refusal);
    if (adapter.isReadOnly && readOnlyRefusal) throw mongoError('MONGO_READ_ONLY', readOnlyRefusal);
  }
  const hasBeforeImages = Number.parseInt(await adapter.getVersion(), 10) >= BEFORE_IMAGES_VERSION;
  const watched: Watched = {
    req,
    filter,
    options: {
      ...(req.withDocuments ? { fullDocument: 'updateLookup' } : {}),
      ...(hasBeforeImages ? { fullDocumentBeforeChange: 'whenAvailable' } : {})
    }
  };
  const progress = new ChangesProgress(sink, adapter.server.isSharded, req.positionEjson);
  for (let failures = 0; !signal.aborted; failures++) {
    const loss = await adapter.runStoppable(
      (client, run) => readChanges(client, run, watched, progress),
      { signal }
    );
    if (!loss) return;
    if (progress.takeAnswered()) failures = 0;
    progress.lost(loss.message);
    await sleep(RETRY_MS[Math.min(failures, RETRY_MS.length - 1)], signal).catch(() => {});
  }
}

interface Watched {
  readonly req: MongoChangesRequest;
  readonly filter?: MongoObject;
  readonly options: ChangeStreamOptions;
}

/**
 * Whatever happens to the collection itself passes, or the stream would end without saying why. So does the change at
 * `position`: the server filters first and then looks for it, and ends the stream when it is not there. It is not sent
 * again.
 */
export function changesPipeline(
  kinds: readonly MongoChangeKind[],
  filter?: MongoObject,
  position?: Document
): Document[] {
  const all = Object.values(OPERATIONS).flat();
  const wanted = { operationType: { $in: kinds.flatMap(kind => OPERATIONS[kind]) } };
  const documents = filter ? { $and: [wanted, toBsonDocument(filter)] } : wanted;
  return [
    {
      $match: {
        $or: [
          { operationType: { $nin: all } },
          documents,
          ...(position ? [{ _id: { $eq: position } }] : [])
        ]
      }
    },
    // The driver leaves only the items of a list as the bytes the server sent, which keep every type and key.
    { $replaceWith: { _id: '$_id', event: ['$$ROOT'] } }
  ];
}

/** Tells the window how far the stream has come and whether the server answers. */
class ChangesProgress {
  private isWatching = false;
  private hasAnswered = false;
  private reportedAt = 0;

  constructor(
    private readonly sink: ChangesSink,
    private readonly isSharded: boolean,
    public positionEjson: string | undefined
  ) {}

  answered(token: ResumeToken, change?: MongoChange): void {
    this.hasAnswered = true;
    if (token) this.positionEjson = BSON.EJSON.stringify(token as Document, { relaxed: false });
    if (change && this.positionEjson !== undefined) {
      const item = { kind: 'change', change, positionEjson: this.positionEjson } as const;
      this.sink.push(item, JSON.stringify(item).length);
    }
    if (this.isWatching && (change || Date.now() - this.reportedAt < POSITION_MS)) return;
    this.isWatching = true;
    this.reportedAt = Date.now();
    const { positionEjson, isSharded } = this;
    this.sink.push({ kind: 'watching', positionEjson, isSharded }, 200);
  }

  lost(message: string): void {
    if (!this.isWatching && this.reportedAt > 0) return;
    this.isWatching = false;
    this.reportedAt = Date.now();
    this.sink.push({ kind: 'reconnecting', message }, message.length);
  }

  over(): void {
    this.sink.push({ kind: 'over' }, 20);
  }

  /** Whether the server answered since the last time this was asked. */
  takeAnswered(): boolean {
    const { hasAnswered } = this;
    this.hasAnswered = false;
    return hasAnswered;
  }
}

/** Ends without a value when nothing more can come, and with the message when the connection was lost. */
async function readChanges(
  client: MongoClient,
  run: MongoRun,
  { req, filter, options }: Watched,
  progress: ChangesProgress
): Promise<{ readonly message: string } | undefined> {
  const database = client.db(req.database);
  const { positionEjson } = progress;
  const position =
    positionEjson === undefined ? undefined : (BSON.EJSON.parse(positionEjson) as Document);
  const pipeline = changesPipeline(req.kinds, filter, position);
  const settings: ChangeStreamOptions = {
    ...run.options(),
    ...options,
    fieldsAsRaw: { event: true },
    ...(position ? { resumeAfter: position } : {})
  };
  const stream: ChangeStream<Document, Document> = req.collection
    ? database.collection(req.collection).watch(pipeline, settings)
    : database.watch(pipeline, settings);
  try {
    for (;;) {
      // Throws once the window has closed the stream.
      run.options();
      const found = await nextChange(stream, progress);
      const change = found ? changeOf(readBson(found.event[0] as Uint8Array)) : undefined;
      if (change?.operation === 'invalidate' || (!found && stream.closed)) {
        progress.over();
        return undefined;
      }
      progress.answered(stream.resumeToken, change);
    }
  } catch (err) {
    if (isLost(err)) return { message: normalizeMongoError(err).message };
    // The driver went on by itself from a change that this pipeline does not let through. The next one does.
    if (isPositionRefused(err) && progress.positionEjson !== positionEjson) {
      return { message: 'The connection was lost.' };
    }
    throw err;
  } finally {
    await stream.close().catch(() => {});
  }
}

/** The driver looks for the server again without saying so; a long silence shows it. */
async function nextChange(
  stream: ChangeStream<Document, Document>,
  progress: ChangesProgress
): Promise<Document | null> {
  const timer = setTimeout(
    () => progress.lost('The server has not answered for some seconds.'),
    SILENCE_MS
  );
  try {
    return await stream.tryNext();
  } finally {
    clearTimeout(timer);
  }
}

/** `ChangeStreamFatalError`: the change at the position is not there. */
function isPositionRefused(err: unknown): boolean {
  return err instanceof MongoServerError && err.code === 280;
}

function isLost(err: unknown): boolean {
  return (
    isDisconnected(err) ||
    (err instanceof MongoError && err.hasErrorLabel('ResumableChangeStreamError'))
  );
}

function textOf(object: MongoObject | undefined, key: string): string | undefined {
  const value = object && objectEntry(object, key);
  return value?.kind === 'string' ? value.value : undefined;
}

function objectOf(object: MongoObject, key: string): MongoObject | undefined {
  const value = objectEntry(object, key);
  return value?.kind === 'object' ? value : undefined;
}

/** `wallTime` came with server 6.0; the cluster's own time counts whole seconds. */
function timeOf(event: MongoObject): number {
  const wallTime = objectEntry(event, 'wallTime');
  if (wallTime?.kind === 'date') return Number(wallTime.ms);
  const clusterTime = objectEntry(event, 'clusterTime');
  return clusterTime?.kind === 'timestamp' ? clusterTime.seconds * 1_000 : Date.now();
}

export function changeOf(event: MongoObject): MongoChange {
  const tooLarge: MongoChangePart[] = [];
  const partOf = (key: string, part: MongoChangePart): string | undefined => {
    const value = objectOf(event, key);
    const text = value && writeEjson(value);
    if (text === undefined || text.length <= MAX_PART_LENGTH) return text;
    tooLarge.push(part);
    return undefined;
  };
  const key = objectOf(event, 'documentKey');
  const change = {
    operation: textOf(event, 'operationType') ?? 'unknown',
    at: timeOf(event),
    collection: textOf(objectOf(event, 'ns'), 'coll'),
    renamedTo: textOf(objectOf(event, 'to'), 'coll'),
    keyEjson: key && writeEjson(key),
    updateEjson: partOf('updateDescription', 'update'),
    documentEjson: partOf('fullDocument', 'document'),
    beforeEjson: partOf('fullDocumentBeforeChange', 'before')
  };
  return tooLarge.length > 0 ? { ...change, tooLarge } : change;
}
