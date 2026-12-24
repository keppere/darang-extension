// ──────────────────────────────────────────────
// mongoFieldSample.ts: the fields of a collection, for completion and the assistant, from a few of its documents.
// ──────────────────────────────────────────────

import type { Db } from 'mongodb';
import type { ColumnInfo } from '@shared/types/query.types';
import { bsonByteLength } from '@ext/dialect-mongodb/shared/bsonSize';
import { objectEntry, type MongoObject } from '@ext/dialect-mongodb/shared/mongoValue';
import {
  createSchemaAnalyser,
  type InferredField
} from '@ext/dialect-mongodb/shared/schemaAnalyser';
import { fromDriverDocument, TYPED_READ } from './mongoDriverValues';

const SAMPLED_DOCUMENTS = 100;
const SAMPLED_BYTES = 2 * 1024 * 1024;
/** `$sample` reads the whole collection unless it is at least this much larger than the sample. */
const RANDOM_FROM = SAMPLED_DOCUMENTS * 20;
const MAX_TIME_MS = 5_000;
const MAX_FIELDS = 300;

export async function sampleFields(db: Db, name: string): Promise<ColumnInfo[]> {
  const [info] = await db.listCollections({ name }, TYPED_READ).toArray();
  if (!info) return [];
  const details = fromDriverDocument(info);
  const options = objectEntry(details, 'options');
  const validator = options?.kind === 'object' ? objectEntry(options, 'validator') : undefined;
  const type = objectEntry(details, 'type');
  const isView = type?.kind === 'string' && type.value === 'view';

  const analyser = createSchemaAnalyser(validator?.kind === 'object' ? validator : undefined);
  analyser.add(await sampleDocuments(db, name, isView));
  return columnsOf(analyser.schema().fields);
}

async function sampleDocuments(db: Db, name: string, isView: boolean): Promise<MongoObject[]> {
  const collection = db.collection(name);
  // Counting a view would run its whole pipeline.
  const size = isView ? 0 : await collection.estimatedDocumentCount({ maxTimeMS: MAX_TIME_MS });
  const options = { ...TYPED_READ, maxTimeMS: MAX_TIME_MS };
  const cursor =
    size > RANDOM_FROM
      ? collection.aggregate([{ $sample: { size: SAMPLED_DOCUMENTS } }], options)
      : collection.find({}, { ...options, limit: SAMPLED_DOCUMENTS });
  const documents: MongoObject[] = [];
  let bytes = 0;
  try {
    for await (const document of cursor) {
      const value = fromDriverDocument(document);
      documents.push(value);
      bytes += bsonByteLength(value);
      if (bytes >= SAMPLED_BYTES) break;
    }
  } finally {
    await cursor.close();
  }
  return documents;
}

/** Nested fields by the names a query uses, `address.city` and `items.sku`, each after the field that holds it. */
function columnsOf(fields: readonly InferredField[], parent = ''): ColumnInfo[] {
  return fields
    .filter(({ name, isDataKey }) => !isDataKey && !name.includes('.'))
    .flatMap(field => {
      const name = parent + field.name;
      const inner = [...field.fields, ...(field.items?.fields ?? [])];
      return [columnOf(name, field), ...columnsOf(inner, `${name}.`)];
    })
    .slice(0, MAX_FIELDS);
}

function columnOf(name: string, { types, count, outOf }: InferredField): ColumnInfo {
  return {
    name,
    type: types.map(({ type }) => type).join(' | '),
    nullable: count < outOf || types.some(({ type }) => type === 'null'),
    isPrimaryKey: name === '_id',
    isAutoIncrement: false
  };
}
