import { DialectJobName, DialectJobProgress, DialectJobResult } from '@host/shared/dialects';

interface RunDialectJobOptions<K extends DialectJobName> {
    /** Starts the job through the pack's own channel, which answers with the `jobId` of `ctx.dialects.startJob`. */
    start(): Promise<{
        jobId: string;
    }>;
    /** Called once the job has its id, which `cancelJob` takes. */
    onStarted?(jobId: string): void;
    onProgress?(progress: DialectJobProgress<K>): void;
    onWarning?(message: string): void;
}
/** Starts a pack's job and resolves with its result; rejects when the job failed or ended without one. */
declare function runDialectJob<K extends DialectJobName>(options: RunDialectJobOptions<K>): Promise<DialectJobResult<K>>;
/** Asks a running job to stop. How it ended is what `runDialectJob` resolves or rejects with. */
declare function cancelJob(jobId: string): Promise<void>;

export { cancelJob, runDialectJob };
export type { RunDialectJobOptions };
