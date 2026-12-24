// ──────────────────────────────────────────────
// ops.pipeline.ts: the pipeline builder's own reads and its one write. A preview is small, short and never writes; a pipeline
// that ends in `$out` or `$merge` runs only once the user confirmed it.
// ──────────────────────────────────────────────

import type { AggregationCursor, Document } from 'mongodb';
import type { DialectWorkerOps } from '@host/worker/dialect';
import { guardMongoCommand, mongoError } from '@ext/dialect-mongodb/shared';
import { readEjson, writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import type { MongoCommand } from '@ext/dialect-mongodb/shared/mongoScript';
import { mongoObject, type MongoArray } from '@ext/dialect-mongodb/shared/mongoValue';
import type { MongoCollectionTarget } from '@ext/dialect-mongodb/shared/ops';
import {
  planPreview,
  PREVIEW_BYTES,
  PREVIEW_DOCUMENTS,
  PREVIEW_MAX_TIME_MS,
  type MongoPipelinePreview,
  type MongoPreviewPipelineRequest
} from '@ext/dialect-mongodb/shared/pipelineOps';
import { readBson } from './bsonReader';
import type { MongoAdapter } from './MongoAdapter';
import { pipelineStages } from './mongoArguments';
import { assertMongoRunAllowed } from './mongoRunGuard';
import { NO_TIME_LIMIT } from './mongoRuns';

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

function previewPipeline(
  adapter: MongoAdapter,
  { database, collection, pipelineEjson }: MongoPreviewPipelineRequest,
  signal: AbortSignal
): Promise<MongoPipelinePreview> {
  return adapter.runStoppable(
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
      return { ...(await readPreview(cursor)), ...(limitedAt !== undefined && { limitedAt }) };
    },
    { signal, maxTimeMs: PREVIEW_MAX_TIME_MS }
  );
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
): Promise<void> {
  const command = aggregateOf(collection, pipeline);
  assertMongoRunAllowed([command], {
    readOnly: adapter.isReadOnly,
    asksFirst: true,
    confirmed: isConfirmed
  });
  if (guardMongoCommand(command).access !== 'write') {
    throw mongoError('MONGO_UNSUPPORTED', 'This pipeline writes nothing.');
  }
  await adapter.runStoppable(
    async (client, run) => {
      const target = client.db(database).collection(collection);
      await target.aggregate(pipelineStages(pipeline.items), run.options()).toArray();
    },
    { signal, maxTimeMs: NO_TIME_LIMIT }
  );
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
      await runWritingPipeline(adapter, target, pipeline, { isConfirmed, signal });
      return { done: true };
    }
  }
} satisfies DialectWorkerOps<MongoAdapter>;
