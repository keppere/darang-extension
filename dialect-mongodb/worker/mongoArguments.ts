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

/** The driver checks each direction and knows `$meta` only in a plain object. */
export function sortArgument(sort: MongoObject): Map<string, 1 | -1> {
  const directions = sort.entries.map(([field, value]): [string, unknown] => [
    field,
    value.kind === 'object' ? plainDocument(value) : toBson(value)
  ]);
  return new Map(directions) as Map<string, 1 | -1>;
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
              value.entries.flatMap(([name, part]): [string, unknown][] => {
                if (name === 'update') return [[name, updateArgument(part)]];
                return name === 'sort' && part.kind === 'object'
                  ? [[name, sortArgument(part)]]
                  : [];
              })
            )
          }
        : toBson(value)
    ])
  );
}
