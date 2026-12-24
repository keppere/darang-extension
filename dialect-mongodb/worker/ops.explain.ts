// ──────────────────────────────────────────────
// ops.explain.ts: how the server runs a query. `queryPlanner` runs nothing; `executionStats` runs the query, within the
// time of any read and until Stop, and never one that writes (`mongoGuard.ts` refuses it).
// ──────────────────────────────────────────────

import type { DialectWorkerOps } from '@host/worker/dialect';
import { mongoError } from '@ext/dialect-mongodb/shared';
import {
  explainedCommand,
  measureRefusal,
  type MongoExplainRequest,
  type MongoExplainResult
} from '@ext/dialect-mongodb/shared/explainOps';
import { writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import type { MongoExplainableCommand } from '@ext/dialect-mongodb/shared/mongoScript';
import { mongoObject, objectEntry, withoutEntry } from '@ext/dialect-mongodb/shared/mongoValue';
import { MONGO_MAX_TIME_MS } from '@ext/dialect-mongodb/shared/ops';
import type { MongoAdapter } from './MongoAdapter';
import { explainCommand, replyEntries } from './mongoCommandRunner';
import { assertMongoRunAllowed } from './mongoRunGuard';

/** The query's own time limit, unless it asks for none. */
function ownTimeLimit({ options }: MongoExplainableCommand): number | undefined {
  const limit = objectEntry(options, 'maxTimeMS');
  const ms = limit && 'text' in limit ? Number(limit.text) : 0;
  return ms > 0 ? Math.min(ms, MONGO_MAX_TIME_MS) : undefined;
}

async function explain(
  adapter: MongoAdapter,
  { database, query, mode, confirmed }: MongoExplainRequest,
  signal?: AbortSignal
): Promise<MongoExplainResult> {
  const asked = explainedCommand(query);
  const refusal = mode === 'executionStats' ? measureRefusal(query) : undefined;
  if (refusal) throw mongoError('MONGO_REFUSED', refusal);
  assertMongoRunAllowed([{ kind: 'explain', verbosity: mode, command: asked }], {
    readOnly: adapter.isReadOnly,
    asksFirst: adapter.asksBeforeDangerous,
    // Planning runs nothing that would have to be confirmed.
    confirmed: confirmed || mode === 'queryPlanner'
  });
  const command = { ...asked, options: withoutEntry(asked.options, 'maxTimeMS') };
  const reply = await adapter.runStoppable(
    (client, run) => explainCommand(command, mode, client.db(database), run),
    { signal, maxTimeMs: ownTimeLimit(asked) }
  );
  return { replyEjson: writeEjson(mongoObject(replyEntries(reply))) };
}

export const mongoExplainOps = {
  'mongo.explain': {
    writes: false,
    run: (adapter, req, { signal }) => explain(adapter, req, signal)
  }
} satisfies DialectWorkerOps<MongoAdapter>;
