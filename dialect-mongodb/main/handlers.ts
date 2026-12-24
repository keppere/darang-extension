// ──────────────────────────────────────────────
// The pack's IPC: `mongodb:call` checks a request and runs its op in the connection's worker through
// `ctx.dialects.callOp`, which refuses a connection that is not MongoDB. A call with a `requestId` can be stopped with
// `mongodb:cancel` for the same connection.
// ──────────────────────────────────────────────

import type { MainContext } from '@host/main/lifecycle';
import {
  invalidMongoRequest,
  isMongoOpId,
  MONGO_REQUEST_PARSERS,
  requestRecord,
  requestText
} from '@ext/dialect-mongodb/shared/ops';
import '@ext/dialect-mongodb/shared/ipc';

const MAX_ID_LENGTH = 128;

function requestId(value: unknown, what: string): string {
  const id = requestText(value, what, MAX_ID_LENGTH);
  if (id === '') throw invalidMongoRequest(`${what} is empty`);
  return id;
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
}
