import { W as WorkerAdapter } from '../../chunks/types-spcSVdUP.js';
export { D as DatabaseAdapter, Q as QueryExecOptions, R as ReadSnapshotOptions, a as WriteSessionOptions } from '../../chunks/types-spcSVdUP.js';
import { DialectCore, DialectOpName, DialectOpRequest, DialectOpResult, DialectStreamName, DialectStreamRequest, DialectStreamItem } from '@host/shared/dialects';
import { ConnectionConfig } from '@shared/types/connection.types';
export { encodeRawBytes, hasRawBytes } from '@shared/utils/rawBytes';
import '@host/shared/dialects/queryExecution';
import '@shared/types/export.types';
import '@shared/types/import.types';
import '@shared/types/query.types';

/** The configured connect timeout, in the milliseconds pg and mysql2 want. Default 10 s. */
declare function connectTimeoutMs(config: Pick<ConnectionConfig, 'connectTimeoutSec'>): number;

/** What a running op is given besides its request. */
interface DialectOpContext {
    /** Aborted when the caller cancels or the connection closes: stop at the next step. */
    readonly signal: AbortSignal;
}
/** One dialect op in the worker. */
interface DialectWorkerOp<K extends DialectOpName, A extends WorkerAdapter = WorkerAdapter> {
    /** Whether the op changes data: the worker refuses it on a read-only connection. */
    readonly writes: boolean;
    run(adapter: A, req: DialectOpRequest<K>, ctx: DialectOpContext): Promise<DialectOpResult<K>>;
}
type DialectWorkerOps<A extends WorkerAdapter = WorkerAdapter> = {
    readonly [K in DialectOpName]?: DialectWorkerOp<K, A>;
};
/** Sink a running dialect stream op pushes items into; the host batches, bounds memory and handles backpressure. */
interface DialectStreamSink<T = unknown> {
    /** Queue one item with its approximate byte size; oldest buffered items drop if the window stops acking. */
    push(item: T, byteSize: number): void;
    /** Signal an unrecoverable error from the source: posts a final `{ kind: 'end', error }` and closes the stream. */
    fail(err: unknown): void;
}
/** What a running stream op is given besides its request and sink. */
interface DialectStreamContext {
    readonly streamId: string;
    /** Aborted when the stream closes or the connection disconnects. */
    readonly signal: AbortSignal;
}
type DialectStreamCleanup = () => void | Promise<void>;
/** One dialect stream op in the worker: sets up its source and returns a cleanup function. */
interface DialectWorkerStream<K extends DialectStreamName, A extends WorkerAdapter = WorkerAdapter> {
    open(adapter: A, req: DialectStreamRequest<K>, sink: DialectStreamSink<DialectStreamItem<K>>, ctx: DialectStreamContext): DialectStreamCleanup | Promise<DialectStreamCleanup>;
}
type DialectWorkerStreams<A extends WorkerAdapter = WorkerAdapter> = {
    readonly [K in DialectStreamName]?: DialectWorkerStream<K, A>;
};
interface DialectWorker {
    /** Registered in the worker before the first adapter: the adapter's SQL helpers read its rules. */
    readonly core: DialectCore;
    createAdapter(): WorkerAdapter | Promise<WorkerAdapter>;
    readonly ops?: DialectWorkerOps;
    readonly streams?: DialectWorkerStreams;
    isReadOnly?(config: ConnectionConfig): boolean;
}

export { WorkerAdapter, connectTimeoutMs };
export type { DialectOpContext, DialectStreamCleanup, DialectStreamContext, DialectStreamSink, DialectWorker, DialectWorkerOp, DialectWorkerOps, DialectWorkerStream, DialectWorkerStreams };
