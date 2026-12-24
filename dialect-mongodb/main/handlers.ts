// ──────────────────────────────────────────────
// The pack's IPC: `mongodb:call` checks a request and runs its op in the connection's worker through
// `ctx.dialects.callOp`, which refuses a connection that is not MongoDB. A call with a `requestId` can be stopped with
// `mongodb:cancel` for the same connection. `mongodb:start-job` starts an import or export; the window follows and stops
// it through the host's own job channels.
// ──────────────────────────────────────────────

import type { MainContext } from '@host/main/lifecycle';
import {
  invalidMongoRequest,
  isMongoOpId,
  MONGO_REQUEST_PARSERS,
  requestRecord,
  requestText
} from '@ext/dialect-mongodb/shared/ops';
import { isMongoJobId, MONGO_JOB_PARSERS } from '@ext/dialect-mongodb/shared/transfer/ops';
import '@ext/dialect-mongodb/shared/ipc';

const MAX_ID_LENGTH = 128;

function requestId(value: unknown, what: string): string {
  const id = requestText(value, what, MAX_ID_LENGTH);
  if (id === '') throw invalidMongoRequest(`${what} is empty`);
  return id;
}

/** The jobs under way, so that closing the app or turning the pack off stops them first. */
let stopJobs = new AbortController();
const jobsUnderWay = new Set<Promise<void>>();

/** An unfinished export deletes its file, an import ends its batch on the server; both need the connection still open. */
export async function stopMongoJobs(): Promise<void> {
  stopJobs.abort();
  await Promise.all(jobsUnderWay);
}

export function registerMongoHandlers(ctx: MainContext): void {
  const running = new Map<string, AbortController>();
  const keyOf = (connectionId: string, id: string) => JSON.stringify([connectionId, id]);

  ctx.ipc.handle('mongodb:call', async (message: unknown) => {
    const call = requestRecord(message);
    const connectionId = requestId(call.connectionId, 'connectionId');
    const { op } = call;
    if (!isMongoOpId(op)) throw invalidMongoRequest('unknown operation');
    const req = MONGO_REQUEST_PARSERS[op](call.req);
    if (call.requestId === undefined) return ctx.dialects.callOp(connectionId, op, req);

    const key = keyOf(connectionId, requestId(call.requestId, 'requestId'));
    if (running.has(key)) throw invalidMongoRequest('requestId is already in use');
    const abort = new AbortController();
    running.set(key, abort);
    try {
      return await ctx.dialects.callOp(connectionId, op, req, { signal: abort.signal });
    } finally {
      running.delete(key);
    }
  });

  ctx.ipc.handle('mongodb:cancel', async (message: unknown) => {
    const target = requestRecord(message);
    const key = keyOf(
      requestId(target.connectionId, 'connectionId'),
      requestId(target.requestId, 'requestId')
    );
    running.get(key)?.abort();
  });

  stopJobs = new AbortController();
  ctx.ipc.handle('mongodb:start-job', async (message: unknown, { sender }) => {
    const start = requestRecord(message);
    const { job } = start;
    if (!isMongoJobId(job)) throw invalidMongoRequest('unknown job');
    const { jobId, settled } = await ctx.dialects.startJob(
      requestId(start.connectionId, 'connectionId'),
      job,
      MONGO_JOB_PARSERS[job](start.req),
      { owner: sender, signal: stopJobs.signal }
    );
    jobsUnderWay.add(settled);
    void settled.finally(() => jobsUnderWay.delete(settled));
    return { jobId };
  });
}
