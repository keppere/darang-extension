import { DialectCore } from '@host/shared/dialects';
import { WorkerAdapter, DialectWorkerOps, DialectWorkerStreams, DialectWorker } from '@host/worker/dialect';

interface DialectWorkerDefinition<A extends WorkerAdapter = WorkerAdapter> {
    kind: 'dialect';
    core: DialectCore;
    createAdapter(): A | Promise<A>;
    /** The pack's dialect ops, each run on this pack's own adapter. */
    ops?: DialectWorkerOps<A>;
    /** The pack's dialect stream ops, each streaming batches to a window over a MessagePort. */
    streams?: DialectWorkerStreams<A>;
    /** Whether a connection is read-only, so the worker refuses its write ops; absent, none is. */
    isReadOnly?: DialectWorker['isReadOnly'];
}
declare function defineWorkerExtension<A extends WorkerAdapter>(definition: DialectWorkerDefinition<A>): DialectWorker;

export { defineWorkerExtension };
export type { DialectWorkerDefinition };
