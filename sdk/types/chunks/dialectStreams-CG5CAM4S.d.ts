import { DialectOpName, DialectOpRequest, DialectOpCallOptions, DialectOpResult, DialectStreamName, DialectStreamRequest, DialectStreamOpenResult } from '@host/shared/dialects';
import { MessagePortMain } from 'electron';
import { IpcEvent } from '@shared/types/ipc.events';

type CallDialectOp = <K extends DialectOpName>(connectionId: string, op: K, req: DialectOpRequest<K>, options?: DialectOpCallOptions) => Promise<DialectOpResult<K>>;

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

export type { CallDialectOp as C, OpenDialectStream as O, CloseDialectStream as a };
