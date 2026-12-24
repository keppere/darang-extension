// ──────────────────────────────────────────────
// mongoArguments.ts: arguments of driver calls in which the driver itself looks for fields: `$out` in the last stage, `$set`
// in an update, `updateOne` in a bulk write. It finds none in the `Map` that `bsonWriter.ts` makes, so their outer level is a
// plain object here.
// ──────────────────────────────────────────────

import type { Document } from 'mongodb';
import type { MongoObject, MongoValue } from '@ext/dialect-mongodb/shared/mongoValue';
import { toBson, toBsonDocument } from './bsonWriter';

export function plainDocument(object: MongoObject): Document {
  return Object.fromEntries(toBsonDocument(object).entries()) as Document;
}

export function pipelineStages(stages: readonly MongoValue[]): Document[] {
  return stages.map(stage => plainArgument(stage) as Document);
}

/** An update: a document of operators, or a pipeline. */
export function updateArgument(update: MongoValue): Document {
  return plainArgument(update) as Document;
}

function plainArgument(value: MongoValue): unknown {
  if (value.kind === 'object') return plainDocument(value);
  return value.kind === 'array' ? value.items.map(plainArgument) : toBson(value);
}

/** One operation of a bulk write: `{ updateOne: { filter, update, … } }`. */
export function bulkOperation(operation: MongoValue): unknown {
  if (operation.kind !== 'object') return toBson(operation);
  return Object.fromEntries(
    operation.entries.map(([kind, value]) => [
      kind,
      value.kind === 'object'
        ? {
            ...plainDocument(value),
            ...Object.fromEntries(
              value.entries.flatMap(([name, part]) =>
                name === 'update' ? [[name, updateArgument(part)]] : []
              )
            )
          }
        : toBson(value)
    ])
  );
}
