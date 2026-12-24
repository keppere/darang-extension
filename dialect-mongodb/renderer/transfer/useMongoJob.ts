// ──────────────────────────────────────────────
// useMongoJob.ts: one job of the pack, from its start to how it ended. Leaving the dialog stops a job that still runs.
// ──────────────────────────────────────────────

import { useEffect, useRef, useState } from 'react';
import { cancelJob, runDialectJob } from '@host/renderer/jobs';
import { log as rootLog } from '@host/renderer/log';
import type {
  DialectJobProgress,
  DialectJobRequest,
  DialectJobResult
} from '@host/shared/dialects';
import { bestEffort } from '@shared/utils/async';
import { errorMessage } from '@shared/utils/errors';
import type { MongoJobId } from '@ext/dialect-mongodb/shared/transfer/ops';
import { startMongoJob } from '../mongo.api';

const log = rootLog.child('mongo-transfer');

export type JobRun<K extends MongoJobId> =
  | { readonly kind: 'idle' }
  | {
      readonly kind: 'running';
      readonly progress?: DialectJobProgress<K>;
      readonly isStopping: boolean;
    }
  | {
      readonly kind: 'ended';
      readonly result: DialectJobResult<K>;
      readonly warnings: readonly string[];
    }
  /** It was refused, or ended without a result. `hadBegun`: it had reported progress before. */
  | { readonly kind: 'failed'; readonly message: string; readonly hadBegun: boolean };

export interface MongoJob<K extends MongoJobId> {
  readonly run: JobRun<K>;
  /** Resolves when the job is over. */
  start(req: DialectJobRequest<K>): Promise<void>;
  stop(): void;
}

/** What the running job is told apart by from one that the dialog left behind. */
interface CurrentJob {
  jobId?: string;
  wantsStop: boolean;
}

function requestStop(job: CurrentJob): void {
  job.wantsStop = true;
  if (job.jobId) void bestEffort(cancelJob(job.jobId), 'stop a job', log);
}

export function useMongoJob<K extends MongoJobId>(connectionId: string, name: K): MongoJob<K> {
  const [run, setRun] = useState<JobRun<K>>({ kind: 'idle' });
  const current = useRef<CurrentJob>(undefined);

  useEffect(
    () => () => {
      if (current.current) requestStop(current.current);
      current.current = undefined;
    },
    []
  );

  const start = async (req: DialectJobRequest<K>) => {
    const job: CurrentJob = { wantsStop: false };
    current.current = job;
    const warnings: string[] = [];
    let hadBegun = false;
    const show = (next: JobRun<K>) => {
      if (current.current === job) setRun(next);
    };
    show({ kind: 'running', isStopping: false });
    try {
      const result = await runDialectJob<K>({
        start: () => startMongoJob(connectionId, name, req),
        onStarted: jobId => {
          job.jobId = jobId;
          if (job.wantsStop) requestStop(job);
        },
        onProgress: progress => {
          hadBegun = true;
          show({ kind: 'running', progress, isStopping: job.wantsStop });
        },
        onWarning: message => warnings.push(message)
      });
      show({ kind: 'ended', result, warnings });
    } catch (err) {
      show({ kind: 'failed', message: errorMessage(err), hadBegun });
    } finally {
      if (current.current === job) current.current = undefined;
    }
  };

  const stop = () => {
    if (!current.current) return;
    requestStop(current.current);
    setRun(shown => (shown.kind === 'running' ? { ...shown, isStopping: true } : shown));
  };

  return { run, start, stop };
}
