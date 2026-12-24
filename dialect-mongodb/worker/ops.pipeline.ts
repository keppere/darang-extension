// ──────────────────────────────────────────────
// ops.pipeline.ts: the pipeline builder's own reads and its one write. A preview is small, short and never writes; a pipeline
// that ends in `$out` or `$merge` runs only once the user confirmed it.
// ──────────────────────────────────────────────

import { MongoError, MongoServerError, type AggregationCursor, type Document } from 'mongodb';
import { errorCode, errorMessage } from '@shared/utils/errors';
import type { DialectWorkerOps } from '@host/worker/dialect';
import { guardMongoCommand, mongoError } from '@ext/dialect-mongodb/shared';
import { readEjson, writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import type { MongoErrorCode } from '@ext/dialect-mongodb/shared/mongoErrors';
import type { MongoCommand } from '@ext/dialect-mongodb/shared/mongoScript';
import { mongoObject, type MongoArray } from '@ext/dialect-mongodb/shared/mongoValue';
import type { MongoCollectionTarget } from '@ext/dialect-mongodb/shared/ops';
import {
  leftBehind,
  planPreview,
  PREVIEW_BYTES,
  PREVIEW_DOCUMENTS,
  PREVIEW_MAX_TIME_MS,
  type MongoPipelinePreview,
  type MongoPreviewOutcome,
  type MongoPreviewPipelineRequest,
  type MongoRunPipelineOutcome
} from '@ext/dialect-mongodb/shared/pipelineOps';
import { readBson } from './bsonReader';
import type { MongoAdapter } from './MongoAdapter';
import { pipelineStages } from './mongoArguments';
import { assertMongoRunAllowed } from './mongoRunGuard';
import { NO_TIME_LIMIT } from './mongoRuns';
import { isStopped, withSentence, writeFailure } from './mongoWriteErrors';

function readPipeline(ejson: string): MongoArray {
  const pipeline = readEjson(ejson);
  if (pipeline.kind !== 'array') {
    throw mongoError('MONGO_UNSUPPORTED', 'A pipeline is a list of stages.');
  }
  return pipeline;
}

const aggregateOf = (collection: string, pipeline: MongoArray): MongoCommand => ({
  kind: 'aggregate',
  collection,
  pipeline,
  options: mongoObject()
});

async function previewPipeline(
  adapter: MongoAdapter,
  { database, collection, pipelineEjson }: MongoPreviewPipelineRequest,
  signal: AbortSignal
): Promise<MongoPreviewOutcome> {
  let refusal: string | undefined;
  const reading = adapter.runStoppable(
    async (client, run) => {
      const asked = readPipeline(pipelineEjson);
      // Whatever the window checked: nobody confirms a preview, so it is judged like a read-only connection.
      const { readOnlyRefusal } = guardMongoCommand(aggregateOf(collection, asked));
      if (readOnlyRefusal) throw mongoError('MONGO_REFUSED', readOnlyRefusal);
      const { pipeline, limitedAt } = planPreview(asked);
      const cursor = client
        .db(database)
        .collection(collection)
        .aggregate(pipelineStages(pipeline.items), {
          ...run.options(),
          raw: true,
          allowDiskUse: false,
          batchSize: PREVIEW_DOCUMENTS + 1,
          readPreference: client.readPreference
        });
      try {
        return { ...(await readPreview(cursor)), ...(limitedAt !== undefined && { limitedAt }) };
      } catch (err) {
        if (err instanceof MongoServerError) refusal = errorMessage(err);
        throw err;
      }
    },
    { signal, maxTimeMs: PREVIEW_MAX_TIME_MS }
  );
  try {
    return { kind: 'done', preview: await reading };
  } catch (err) {
    if (refusal === undefined || signal.aborted) throw err;
    return { kind: 'failed', message: refusal };
  }
}

async function readPreview(cursor: AggregationCursor<Document>): Promise<MongoPipelinePreview> {
  const documentEjsons: string[] = [];
  let bytes = 0;
  try {
    for await (const raw of cursor) {
      if (documentEjsons.length === PREVIEW_DOCUMENTS) {
        return { documentEjsons, hasMore: true, isCutBySize: false };
      }
      const document = raw as Uint8Array;
      bytes += document.byteLength;
      if (bytes > PREVIEW_BYTES) return { documentEjsons, hasMore: true, isCutBySize: true };
      documentEjsons.push(writeEjson(readBson(document)));
    }
    return { documentEjsons, hasMore: false, isCutBySize: false };
  } finally {
    await cursor.close();
  }
}

/** Only for a pipeline that writes: one that reads belongs in a query tab, which has room for its result. */
async function runWritingPipeline(
  adapter: MongoAdapter,
  { database, collection }: MongoCollectionTarget,
  pipeline: MongoArray,
  { isConfirmed, signal }: { isConfirmed: boolean; signal: AbortSignal }
): Promise<MongoRunPipelineOutcome> {
  const command = aggregateOf(collection, pipeline);
  assertMongoRunAllowed([command], {
    readOnly: adapter.isReadOnly,
    asksFirst: true,
    confirmed: isConfirmed
  });
  if (guardMongoCommand(command).access !== 'write') {
    throw mongoError('MONGO_UNSUPPORTED', 'This pipeline writes nothing.');
  }
  let failure: MongoRunPipelineOutcome | undefined;
  const running = adapter.runStoppable(
    async (client, run) => {
      const target = client.db(database).collection(collection);
      try {
        await target.aggregate(pipelineStages(pipeline.items), run.options()).toArray();
      } catch (err) {
        if (err instanceof MongoError) failure = pipelineFailure(err, pipeline);
        throw err;
      }
    },
    { signal, maxTimeMs: NO_TIME_LIMIT }
  );
  try {
    await running;
    return { kind: 'done' };
  } catch (err) {
    const stopped = stopOutcome(err, pipeline);
    if (stopped) return stopped;
    if (!failure) throw err;
    return failure;
  }
}

/** Undefined when it did not end because of a Stop. */
function stopOutcome(err: unknown, pipeline: MongoArray): MongoRunPipelineOutcome | undefined {
  const isUnconfirmed = errorCode(err) === ('MONGO_STOP_UNCONFIRMED' satisfies MongoErrorCode);
  if (!isUnconfirmed && !isStopped(err)) return undefined;
  const message = withSentence(errorMessage(err), leftBehind(pipeline, isUnconfirmed)).trimEnd();
  return { kind: 'stopped', message };
}

function pipelineFailure(err: MongoError, pipeline: MongoArray): MongoRunPipelineOutcome {
  const isOpen = writeFailure(err).kind === 'unknown';
  const answer = isOpen ? 'The server did not confirm that it ran:' : 'The pipeline failed:';
  const reason = withSentence(errorMessage(err), leftBehind(pipeline, isOpen));
  const message = `${answer} ${reason}`.trimEnd();
  return { kind: isOpen ? 'unknown' : 'failed', message };
}

export const mongoPipelineOps = {
  'mongo.previewPipeline': {
    writes: false,
    run: (adapter, request, { signal }) => previewPipeline(adapter, request, signal)
  },

  'mongo.runPipeline': {
    writes: true,
    async run(adapter, { pipelineEjson, isConfirmed, ...target }, { signal }) {
      const pipeline = readPipeline(pipelineEjson);
      return runWritingPipeline(adapter, target, pipeline, { isConfirmed, signal });
    }
  }
} satisfies DialectWorkerOps<MongoAdapter>;
