// ──────────────────────────────────────────────
// ops.pipeline.ts: the pipeline builder's own reads and its one write. A preview is small, short and never writes; a pipeline
// that ends in `$out` or `$merge` runs only once the user confirmed it.
// ──────────────────────────────────────────────

import { MongoServerError, type AggregationCursor, type Document, type MongoClient } from 'mongodb';
import type { DialectWorkerOps } from '@host/worker/dialect';
import { guardMongoCommand, mongoError, mongoErrorText } from '@ext/dialect-mongodb/shared';
import { readEjson, writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import type { MongoCommand } from '@ext/dialect-mongodb/shared/mongoScript';
import { mongoObject, type MongoArray } from '@ext/dialect-mongodb/shared/mongoValue';
import type { MongoCollectionTarget } from '@ext/dialect-mongodb/shared/ops';
import {
  firstSearch,
  leftBehind,
  planPreview,
  PREVIEW_BYTES,
  PREVIEW_DOCUMENTS,
  PREVIEW_INPUT_DOCUMENTS,
  PREVIEW_MAX_TIME_MS,
  type MongoPipelinePreview,
  type MongoPreviewOutcome,
  type MongoPreviewPipelineRequest,
  type MongoRunPipelineOutcome,
  type PreviewPlan
} from '@ext/dialect-mongodb/shared/pipelineOps';
import { readBson } from './bsonReader';
import type { MongoAdapter } from './MongoAdapter';
import { pipelineStages } from './mongoArguments';
import { assertMongoRunAllowed } from './mongoRunGuard';
import { NO_TIME_LIMIT, type MongoRun } from './mongoRuns';
import { withSentence } from './mongoWriteErrors';
import { searchIndexNote } from './ops.search';
import { storedDocumentCount } from './schemaAnalysis';
import { runStoppableWrite, type StoppableWrite } from './stoppableWrite';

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
      const plan = planPreview(asked);
      const { pipeline } = plan;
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
        const preview = await readPreview(cursor);
        const limitedAt = (await gotEverything(client, run, { database, collection }, plan))
          ? undefined
          : plan.limitedAt;
        const note = await missingIndexNote(client, run, { database, collection }, asked, preview);
        return {
          ...preview,
          ...(limitedAt !== undefined && { limitedAt }),
          ...(note !== undefined && { note })
        };
      } catch (err) {
        if (err instanceof MongoServerError) refusal = previewFailure(err, asked);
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

const MAX_TIME_EXPIRED = 50;

function previewFailure(err: MongoServerError, { items }: MongoArray): string {
  if (err.code !== MAX_TIME_EXPIRED) return mongoErrorText(err);
  const first = items[0]?.kind === 'object' ? items[0].entries[0]?.[0] : undefined;
  const hint =
    first === '$match'
      ? 'An index on the fields of the first $match can make it faster.'
      : 'A $match or $limit in front makes it faster.';
  return `The preview was stopped after ${PREVIEW_MAX_TIME_MS / 1000} seconds. ${hint}`;
}

/** Whether the limit before a stage left nothing out, so that there is nothing to warn of. */
async function gotEverything(
  client: MongoClient,
  run: MongoRun,
  { database, collection }: MongoCollectionTarget,
  { limitedAt, isInputWithinCollection }: PreviewPlan
): Promise<boolean> {
  if (limitedAt === undefined || !isInputWithinCollection) return false;
  const total = await storedDocumentCount(client.db(database), collection, run);
  return total !== undefined && total <= PREVIEW_INPUT_DOCUMENTS;
}

/** A search in an index that is not there finds nothing, or counts to 0, and the server says no more than that. */
async function missingIndexNote(
  client: MongoClient,
  run: MongoRun,
  target: MongoCollectionTarget,
  pipeline: MongoArray,
  { documentEjsons }: MongoPipelinePreview
): Promise<string | undefined> {
  const search = firstSearch(pipeline);
  if (!search || (documentEjsons.length > 0 && search.operator !== '$searchMeta')) return undefined;
  return searchIndexNote(client, run, target, search.body);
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
  const write = await runStoppableWrite(
    adapter,
    (client, run) =>
      client
        .db(database)
        .collection(collection)
        .aggregate(pipelineStages(pipeline.items), run.options())
        .toArray(),
    { signal, maxTimeMs: NO_TIME_LIMIT }
  );
  return outcomeOf(write, pipeline);
}

function outcomeOf(write: StoppableWrite, pipeline: MongoArray): MongoRunPipelineOutcome {
  if (write.kind === 'done') return write;
  const { kind } = write;
  const isOpen = kind === 'unknown' || (kind === 'stopped' && !write.isConfirmed);
  const message = withSentence(write.message, leftBehind(pipeline, isOpen)).trimEnd();
  if (kind === 'stopped') return { kind, message };
  const answer = isOpen ? 'The server did not confirm that it ran:' : 'The pipeline failed:';
  return { kind, message: `${answer} ${message}` };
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
