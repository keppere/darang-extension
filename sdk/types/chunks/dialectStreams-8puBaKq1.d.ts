import { DialectOpName, DialectOpRequest, DialectOpCallOptions, DialectOpResult, DialectJobName, DialectJobRequest, DialectStreamName, DialectStreamRequest, DialectStreamOpenResult } from '@host/shared/dialects';
import { WebContents, MessagePortMain } from 'electron';
import { IpcEvent } from '@shared/types/ipc.events';

type CallDialectOp = <K extends DialectOpName>(connectionId: string, op: K, req: DialectOpRequest<K>, options?: DialectOpCallOptions) => Promise<DialectOpResult<K>>;

/** The window a job belongs to: it gets the progress, and the job stops when it is closed or loaded again. */
type DialectJobOwner = Pick<WebContents, 'isDestroyed' | 'postMessage' | 'send' | 'on' | 'once' | 'removeListener'>;
interface StartDialectJobOptions {
    readonly owner: DialectJobOwner;
    /** Aborting it stops the job, as when the pack is deactivated. */
    readonly signal?: AbortSignal;
}
interface StartedDialectJob {
    readonly jobId: string;
    /** Resolves when the job is over, however it ended; the window gets the outcome. */
    readonly settled: Promise<void>;
}
type StartDialectJob = <K extends DialectJobName>(connectionId: string, job: K, req: DialectJobRequest<K>, options: StartDialectJobOptions) => Promise<StartedDialectJob>;

/** Minimal `WebContents` view needed to deliver a stream port and watch window lifecycle. */
interface DialectStreamOwner {
    readonly id: number;
    isDestroyed(): boolean;
    postMessage(channel: string, message: unknown, transfer?: MessagePortMain[]): void;
    once(event: 'destroyed', listener: () => void): unknown;
    on(event: 'did-navigate', listener: () => void): unknown;
    /** Required: a window that keeps opening and closing streams must not gather listeners. */
    removeListener(event: 'did-navigate' | 'destroyed', listener: () => void): unknown;
}
interface OpenDialectStreamOptions {
    /** The window (`event.sender`) that will receive the transferred MessagePort. */
    readonly owner: DialectStreamOwner;
    /** The channel listed in the calling pack's `manifest.ipc.portEvents`. */
    readonly portEvent: IpcEvent;
    /** Caller-chosen correlation id posted alongside the transferred port. */
    readonly requestId: string;
    /** Aborting while opening cancels the handoff and closes the stream. */
    readonly signal?: AbortSignal;
}
type OpenDialectStream = <K extends DialectStreamName>(connectionId: string, op: K, req: DialectStreamRequest<K>, options: OpenDialectStreamOptions) => Promise<DialectStreamOpenResult>;
type CloseDialectStream = (streamId: string) => Promise<void>;

export type { CallDialectOp as C, OpenDialectStream as O, StartDialectJob as S, CloseDialectStream as a };
