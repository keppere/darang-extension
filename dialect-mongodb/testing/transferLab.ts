// Runs the pack's jobs against the lab the way the host's job worker does: the job in one place, its ops on the
// connection's adapter, with the same rules for read-only connections and for an op that was cancelled.

import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { mongoJobs } from '@ext/dialect-mongodb/main/transfer';
import type { MongoAdapter } from '@ext/dialect-mongodb/worker/MongoAdapter';
import { mongoWorkerOps } from '@ext/dialect-mongodb/worker/ops';
import type {
  DialectJob,
  DialectJobContext,
  DialectJobName,
  DialectJobProgress,
  DialectJobRequest,
  DialectJobs
} from '@host/shared/dialects';

export interface JobRunOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: unknown) => void;
  /** Called after each op that was answered. */
  readonly afterOp?: (op: string) => void | Promise<void>;
}

interface LooseOp {
  readonly writes: boolean;
  run(adapter: MongoAdapter, req: unknown, ctx: { signal: AbortSignal }): Promise<unknown>;
}

function callOp(adapter: MongoAdapter, { afterOp }: JobRunOptions): DialectJobContext['callOp'] {
  const ops: Readonly<Record<string, LooseOp>> = mongoWorkerOps;
  const call = async (name: string, req: unknown, options?: { signal?: AbortSignal }) => {
    const op = ops[name];
    if (op.writes && adapter.isReadOnly) {
      throw Object.assign(new Error('The connection is read-only.'), { code: 'EREADONLY' });
    }
    const signal = options?.signal ?? new AbortController().signal;
    const cancelled = () => Object.assign(new Error('Canceled.'), { code: 'ECANCEL' });
    // What crosses a process is copied.
    const result = await op.run(adapter, structuredClone(req), { signal }).catch(err => {
      throw signal.aborted ? cancelled() : err;
    });
    if (signal.aborted) throw cancelled();
    await afterOp?.(name);
    return structuredClone(result);
  };
  return call as DialectJobContext['callOp'];
}

export async function runMongoJob<K extends DialectJobName>(
  adapter: MongoAdapter,
  job: K,
  req: DialectJobRequest<K>,
  options: JobRunOptions = {}
) {
  const warnings: string[] = [];
  const { run } = mongoJobs[job] as DialectJob<
    DialectJobRequest<K>,
    DialectJobs[K]['res'],
    DialectJobProgress<K>
  >;
  const result = await run(req, {
    callOp: callOp(adapter, options),
    signal: options.signal ?? new AbortController().signal,
    onProgress: progress => options.onProgress?.(progress),
    onWarning: message => warnings.push(message)
  });
  return { ...result, warnings };
}

/** What this process still uses after a full garbage collection. */
export function liveMemory(): number {
  setFlagsFromString('--expose_gc');
  (runInNewContext('gc') as () => void)();
  const { heapUsed, arrayBuffers } = process.memoryUsage();
  return heapUsed + arrayBuffers;
}
