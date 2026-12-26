// ──────────────────────────────────────────────
// ops.schema.ts: the schema of a collection, and creating, renaming and dropping collections and views.
// ──────────────────────────────────────────────

import { MongoServerError, type Db, type Document } from 'mongodb';
import type { DialectWorkerOps } from '@host/worker/dialect';
import { mongoError } from '@ext/dialect-mongodb/shared';
import { readEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import { storedValueRefusal } from '@ext/dialect-mongodb/shared/mongoGuard';
import type { MongoValue } from '@ext/dialect-mongodb/shared/mongoValue';
import type { MongoCollectionDefinition } from '@ext/dialect-mongodb/shared/schemaOps';
import { toBson } from './bsonWriter';
import type { MongoAdapter } from './MongoAdapter';
import type { MongoRun } from './mongoRuns';
import { analyseSchema } from './schemaAnalysis';

/** A value the server is going to store and run again: read, checked and ready for a command. */
export function storedValue(ejson: string, what: string, kind: 'object' | 'array'): unknown {
  const value: MongoValue = readEjson(ejson);
  if (value.kind !== kind) throw mongoError('MONGO_UNSUPPORTED', `${what} must be an ${kind}.`);
  const refusal = storedValueRefusal(value);
  if (refusal) throw mongoError('MONGO_UNSUPPORTED', refusal);
  return toBson(value);
}

/** The options of the `create` command. The driver leaves out what is undefined. */
function createOptions(definition: MongoCollectionDefinition): Document {
  switch (definition.kind) {
    case 'plain':
      return {};
    case 'capped':
      return {
        capped: true,
        size: definition.sizeBytes,
        ...(definition.maxDocuments !== undefined && { max: definition.maxDocuments })
      };
    case 'timeseries': {
      const { timeField, metaField, granularity, expireAfterSeconds } = definition;
      return {
        timeseries: {
          timeField,
          ...(metaField !== undefined && { metaField }),
          ...(granularity !== undefined && { granularity })
        },
        ...(expireAfterSeconds !== undefined && { expireAfterSeconds })
      };
    }
    case 'view':
      return {
        viewOn: definition.source,
        pipeline: storedValue(definition.pipelineEjson, 'The pipeline', 'array')
      };
    default:
      return definition satisfies never;
  }
}

async function isTaken(db: Db, name: string, run: MongoRun): Promise<boolean> {
  const options = {
    ...run.options(),
    nameOnly: true,
    authorizedCollections: true,
    readPreference: 'primary'
  } as const;
  return (await db.listCollections({ name }, options).toArray()).length > 0;
}

export const mongoSchemaOps = {
  'mongo.analyseSchema': {
    writes: false,
    run: (adapter, { budget, ...target }, { signal }) =>
      analyseSchema(adapter, target, budget, signal)
  },

  'mongo.createCollection': {
    writes: true,
    async run(adapter, { database, collection, definition }, { signal }) {
      const command = { create: collection, ...createOptions(definition) };
      await adapter.runStoppable(
        async (client, run) => {
          const db = client.db(database);
          // The server says yes to the same collection a second time.
          if (await isTaken(db, collection, run)) {
            throw mongoError(
              'MONGO_REFUSED',
              `There is already a collection or view named "${collection}" in ${database}.`
            );
          }
          await db.command(command, run.options());
        },
        { signal }
      );
      return { done: true };
    }
  },

  'mongo.renameCollection': {
    writes: true,
    async run(adapter, { database, collection, newName }, { signal }) {
      const command = {
        renameCollection: `${database}.${collection}`,
        to: `${database}.${newName}`,
        dropTarget: false
      };
      await adapter.runStoppable(
        async (client, run) => {
          try {
            await client.db('admin').command(command, run.options());
          } catch (err) {
            if (!(err instanceof MongoServerError) || err.codeName !== 'NamespaceExists') throw err;
            throw mongoError(
              'MONGO_REFUSED',
              `There is already a collection or view named "${newName}" in ${database}.`
            );
          }
        },
        { signal }
      );
      return { done: true };
    }
  },

  'mongo.dropCollection': {
    writes: true,
    async run(adapter, { database, collection }, { signal }) {
      await adapter.runStoppable(
        (client, run) => client.db(database).command({ drop: collection }, run.options()),
        { signal }
      );
      return { done: true };
    }
  }
} satisfies DialectWorkerOps<MongoAdapter>;
