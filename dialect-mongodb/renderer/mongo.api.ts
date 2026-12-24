import { extensionInvoke } from '@host/renderer/ipc';
import type { DialectJobRequest, DialectOps } from '@host/shared/dialects/ops';
import type { MongoCallRequest, MongoStartJobRequest } from '@ext/dialect-mongodb/shared/ipc';
import type { MongoOpId } from '@ext/dialect-mongodb/shared/ops';
import type { MongoJobId } from '@ext/dialect-mongodb/shared/transfer/ops';

let lastRequest = 0;

/** Runs one op on an open connection. Aborting `signal` stops it on the server; the promise then rejects. */
export async function callMongo<Op extends MongoOpId>(
  connectionId: string,
  op: Op,
  req: DialectOps[Op]['req'],
  { signal }: { signal?: AbortSignal } = {}
): Promise<DialectOps[Op]['res']> {
  signal?.throwIfAborted();
  const requestId = signal ? `mongo-${Date.now()}-${++lastRequest}` : undefined;
  const cancel = () => {
    if (requestId)
      void extensionInvoke('mongodb:cancel', { connectionId, requestId }).catch(() => {});
  };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    // Both sides of the channel are unions over the ops; `op` ties this request to its own result.
    const call = { connectionId, requestId, op, req } as MongoCallRequest;
    return (await extensionInvoke('mongodb:call', call)) as DialectOps[Op]['res'];
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

/** Starts a job on an open connection. `runDialectJob` follows it to its end. */
export function startMongoJob<Job extends MongoJobId>(
  connectionId: string,
  job: Job,
  req: DialectJobRequest<Job>
): Promise<{ jobId: string }> {
  return extensionInvoke('mongodb:start-job', { connectionId, job, req } as MongoStartJobRequest);
}
