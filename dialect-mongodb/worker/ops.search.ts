// ──────────────────────────────────────────────
// ops.search.ts: the Search and Vector Search indexes of a collection. They live beside the server, in its search process,
// so a server without one refuses all of this, and one with it builds an index after it has answered.
// ──────────────────────────────────────────────

import { MongoServerError, type Document, type MongoClient } from 'mongodb';
import type { DialectWorkerOps } from '@host/worker/dialect';
import { objectEntry, type MongoValue } from '@ext/dialect-mongodb/shared/mongoValue';
import type { MongoCollectionTarget } from '@ext/dialect-mongodb/shared/ops';
import {
  DEFAULT_SEARCH_INDEX,
  readSearchIndex,
  type MongoListSearchIndexesResult,
  type MongoSearchIndex,
  type MongoSearchIndexOutcome
} from '@ext/dialect-mongodb/shared/searchIndexOps';
import type { MongoAdapter } from './MongoAdapter';
import type { MongoRun } from './mongoRuns';
import { serverCode, withSentence } from './mongoWriteErrors';
import { storedValue } from './ops.schema';
import { readRaw } from './schemaAnalysis';
import { runStoppableWrite, type StoppableWrite } from './stoppableWrite';

/**
 * How servers without Search refuse to list: not set up (`SearchNotEnabled`), only on Atlas, a stage or a command they do
 * not know, and one they know but do not run. Also `Unauthorized`: a server checks that first, so it does not tell
 * whether it has Search.
 */
const NO_SEARCH: ReadonlySet<number> = new Set([31082, 6047401, 40324, 59, 115, 13]);

async function readSearchIndexes(
  client: MongoClient,
  run: MongoRun,
  { database, collection }: MongoCollectionTarget
): Promise<MongoSearchIndex[]> {
  const raw = await client
    .db(database)
    .collection(collection)
    .aggregate([{ $listSearchIndexes: {} }], { ...run.options(), raw: true })
    .toArray();
  return raw.map(description => readSearchIndex(readRaw(description)));
}

function listSearchIndexes(
  adapter: MongoAdapter,
  target: MongoCollectionTarget,
  signal: AbortSignal
): Promise<MongoListSearchIndexesResult> {
  return adapter.runStoppable(
    async (client, run): Promise<MongoListSearchIndexesResult> => {
      const refusal = adapter.isReadOnly && { changeRefusal: 'This connection is read-only.' };
      try {
        return {
          kind: 'listed',
          indexes: await readSearchIndexes(client, run, target),
          ...refusal
        };
      } catch (err) {
        const code = err instanceof MongoServerError ? serverCode(err) : undefined;
        if (code !== undefined && NO_SEARCH.has(code)) return { kind: 'absent', ...refusal };
        throw err;
      }
    },
    { signal }
  );
}

/**
 * Why a search stage may have found nothing. The server does not say it: with an index that is not there, or not built
 * yet, a search has no results.
 */
export async function searchIndexNote(
  client: MongoClient,
  run: MongoRun,
  target: MongoCollectionTarget,
  stageBody: MongoValue
): Promise<string | undefined> {
  const named = stageBody.kind === 'object' ? objectEntry(stageBody, 'index') : undefined;
  const name = named?.kind === 'string' ? named.value : DEFAULT_SEARCH_INDEX;
  let indexes: readonly MongoSearchIndex[];
  try {
    indexes = await readSearchIndexes(client, run, target);
  } catch (err) {
    // The search itself has answered; who may not list the indexes only misses the note.
    if (err instanceof MongoServerError) return undefined;
    throw err;
  }
  const index = indexes.find(listed => listed.name === name);
  if (!index) return `This collection has no search index "${name}".`;
  return index.isQueryable ? undefined : `The search index "${name}" cannot be used yet.`;
}

/** The driver puts neither the comment nor the time limit into a plain command. */
function sendCommand(
  client: MongoClient,
  run: MongoRun,
  database: string,
  command: Document
): Promise<Document> {
  const { session, comment, maxTimeMS } = run.options();
  return client.db(database).command({ ...command, comment, maxTimeMS }, { session });
}

function runCommand(
  adapter: MongoAdapter,
  database: string,
  command: Document,
  signal: AbortSignal
): Promise<StoppableWrite> {
  return runStoppableWrite(adapter, (client, run) => sendCommand(client, run, database, command), {
    signal
  });
}

function outcomeOf(write: StoppableWrite, unknown: string): MongoSearchIndexOutcome {
  if (write.kind === 'done' || write.kind === 'failed') return write;
  return { kind: 'unknown', message: withSentence(write.message, unknown) };
}

export const mongoSearchOps = {
  'mongo.listSearchIndexes': {
    writes: false,
    run: (adapter, target, { signal }) => listSearchIndexes(adapter, target, signal)
  },

  'mongo.createSearchIndex': {
    writes: true,
    async run(adapter, { database, collection, index, kind, definitionEjson }, { signal }) {
      const description = {
        name: index,
        // The server's default, which older ones do not know by name.
        ...(kind !== 'search' && { type: kind }),
        definition: storedValue(definitionEjson, 'The definition', 'object')
      };
      const command = { createSearchIndexes: collection, indexes: [description] };
      const write = await runCommand(adapter, database, command, signal);
      return outcomeOf(write, 'The index may or may not have been created.');
    }
  },

  'mongo.updateSearchIndex': {
    writes: true,
    async run(adapter, request, { signal }) {
      const { database, collection, index, definitionEjson, previousEjson } = request;
      const definition = storedValue(definitionEjson, 'The definition', 'object');
      const current = await adapter.runStoppable(
        async (client, run) =>
          (await readSearchIndexes(client, run, request)).find(({ name }) => name === index),
        { signal }
      );
      if (current?.definitionEjson !== previousEjson) {
        const what = current ? 'changed' : 'dropped';
        return { kind: 'failed', message: `Someone else ${what} this index since it was read.` };
      }
      const command = { updateSearchIndex: collection, name: index, definition };
      const write = await runCommand(adapter, database, command, signal);
      return outcomeOf(write, 'The index may or may not have been changed.');
    }
  },

  'mongo.dropSearchIndex': {
    writes: true,
    async run(adapter, { database, collection, index }, { signal }) {
      const command = { dropSearchIndex: collection, name: index };
      let isGone = false;
      const write = await runStoppableWrite(
        adapter,
        async (client, run) => {
          try {
            await sendCommand(client, run, database, command);
          } catch (err) {
            isGone = err instanceof MongoServerError && err.codeName === 'IndexNotFound';
            if (!isGone) throw err;
          }
        },
        { signal }
      );
      if (isGone) return { kind: 'gone' };
      return outcomeOf(write, 'The index may or may not have been dropped.');
    }
  }
} satisfies DialectWorkerOps<MongoAdapter>;
