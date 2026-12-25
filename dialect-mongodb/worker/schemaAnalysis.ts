// ──────────────────────────────────────────────
// schemaAnalysis.ts: reads some documents of a collection within a budget and infers its fields from them.
//
// `$sample` is used only where the server can pick documents at random. On a small collection it reads and sorts
// everything, and on a view it runs the whole pipeline first, so there the first documents are taken.
// ──────────────────────────────────────────────

import type { Db, Document } from 'mongodb';
import { yieldToEventLoop } from '@shared/utils/async';
import { mongoError } from '@ext/dialect-mongodb/shared/mongoErrors';
import { objectEntry, type MongoObject } from '@ext/dialect-mongodb/shared/mongoValue';
import type { MongoCollectionTarget } from '@ext/dialect-mongodb/shared/ops';
import {
  createSchemaAnalyser,
  type SchemaAnalyser
} from '@ext/dialect-mongodb/shared/schemaAnalyser';
import {
  SCHEMA_BUDGETS,
  shouldSample,
  type MongoSchemaAnalysis,
  type SchemaBudget,
  type SchemaBudgetName
} from '@ext/dialect-mongodb/shared/schemaOps';
import { readBson } from './bsonReader';
import type { MongoAdapter } from './MongoAdapter';
import type { MongoRun } from './mongoRuns';

/** The server fills a batch up to 16 MB, so a small budget takes small batches. */
const BATCH_SIZE: Readonly<Record<SchemaBudgetName, number>> = { small: 20, full: 100 };

const TIME_LIMIT_EXCEEDED = 50;

interface CollectionDescription {
  readonly type: string;
  readonly validator?: MongoObject;
}

export function analyseSchema(
  adapter: MongoAdapter,
  { database, collection }: MongoCollectionTarget,
  budgetName: SchemaBudgetName,
  signal?: AbortSignal
): Promise<MongoSchemaAnalysis> {
  const budget = SCHEMA_BUDGETS[budgetName];
  return adapter.runStoppable(
    async (client, run): Promise<MongoSchemaAnalysis> => {
      const db = client.db(database);
      const description = await describeCollection(db, collection, run);
      if (!description && budgetName === 'full') {
        throw mongoError('MONGO_UNSUPPORTED', `There is no collection "${collection}".`);
      }
      const validator = description?.validator;
      const total = await estimatedCount(db, collection, { run, type: description?.type });
      const isSample = shouldSample(total, budget);
      const analyser = createSchemaAnalyser(validator);
      const cutBy = await readDocuments(db, collection, {
        run,
        analyser,
        budget,
        isSample,
        batchSize: BATCH_SIZE[budgetName]
      });
      return {
        schema: analyser.schema(),
        examples: analyser.examples(),
        ...(budgetName === 'full' && { choices: analyser.choices() }),
        budget: budgetName,
        source: isSample ? 'sample' : 'first',
        hasValidator:
          validator !== undefined && objectEntry(validator, '$jsonSchema') !== undefined,
        ...(total !== undefined && { total }),
        ...(cutBy && { cutBy })
      };
    },
    { signal, maxTimeMs: budget.maxTimeMs }
  );
}

/** The server's own estimate, which only a plain collection has: counting a view runs it. */
export async function storedDocumentCount(
  db: Db,
  collection: string,
  run: MongoRun
): Promise<number | undefined> {
  const description = await describeCollection(db, collection, run);
  return estimatedCount(db, collection, { run, type: description?.type });
}

async function estimatedCount(
  db: Db,
  collection: string,
  { run, type }: { readonly run: MongoRun; readonly type: string | undefined }
): Promise<number | undefined> {
  return type === 'collection'
    ? db.collection(collection).estimatedDocumentCount(run.options())
    : undefined;
}

/**
 * Undefined when it is not there. A user who may only read some collections may not list them: the documents then speak
 * for themselves.
 */
async function describeCollection(
  db: Db,
  collection: string,
  run: MongoRun
): Promise<CollectionDescription | undefined> {
  const options = { ...run.options(), raw: true };
  const listed = await db
    .listCollections({ name: collection }, options)
    .toArray()
    .catch((err: unknown) => {
      if (errorCodeName(err) === 'Unauthorized') return undefined;
      throw err;
    });
  if (!listed) return { type: 'unknown' };
  const [raw] = listed;
  if (!raw) return undefined;
  const description = readRaw(raw);
  const type = objectEntry(description, 'type');
  const collectionOptions = objectEntry(description, 'options');
  const validator =
    collectionOptions?.kind === 'object' ? objectEntry(collectionOptions, 'validator') : undefined;
  return {
    type: type?.kind === 'string' ? type.value : 'unknown',
    ...(validator?.kind === 'object' && { validator })
  };
}

interface Reading {
  readonly run: MongoRun;
  readonly analyser: SchemaAnalyser;
  readonly budget: SchemaBudget;
  readonly isSample: boolean;
  readonly batchSize: number;
}

/** Feeds the analyser one document at a time. Returns the limit that ended it early, if one did. */
async function readDocuments(
  db: Db,
  collection: string,
  { run, analyser, budget, isSample, batchSize }: Reading
): Promise<MongoSchemaAnalysis['cutBy']> {
  const options = { ...run.options(), raw: true, batchSize };
  const source = db.collection(collection);
  const cursor = isSample
    ? source.aggregate([{ $sample: { size: budget.documents } }], options)
    : source.find({}, { ...options, limit: budget.documents });
  const deadline = Date.now() + budget.maxTimeMs;
  let count = 0;
  let bytes = 0;
  try {
    for await (const raw of cursor) {
      const { byteLength } = rawBytes(raw);
      // One document over the limit is better than none.
      if (count > 0 && bytes + byteLength > budget.bytes) return 'size';
      analyser.add([readRaw(raw)]);
      count++;
      bytes += byteLength;
      if (count % batchSize === 0) {
        // Lets a Stop in, which the next `options()` call or fetch then sees.
        await yieldToEventLoop();
        run.options();
      }
      if (Date.now() > deadline && count < budget.documents) return 'time';
    }
    return undefined;
  } catch (err) {
    if (count > 0 && (err as { code?: unknown }).code === TIME_LIMIT_EXCEEDED) return 'time';
    throw err;
  } finally {
    await cursor.close();
  }
}

function errorCodeName(err: unknown): unknown {
  return (err as { codeName?: unknown } | undefined)?.codeName;
}

/** With `raw`, the driver gives bytes where its types still say a document. */
function rawBytes(raw: Document): Uint8Array {
  if (!(raw instanceof Uint8Array)) throw new Error('The driver did not give raw BSON.');
  return raw;
}

export function readRaw(raw: Document): MongoObject {
  return readBson(rawBytes(raw));
}
