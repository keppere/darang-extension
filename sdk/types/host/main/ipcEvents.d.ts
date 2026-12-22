import { WebContents, MessagePortMain } from 'electron';
import { IpcEvent, IpcEvents } from '@shared/types/ipc.events';

/** The part of a `WebContents` a push needs (unit tests hand in fakes). */
type EventTarget = Pick<WebContents, 'send'>;
/** A channel without a payload (`undefined`) is sent with no argument. */
type PayloadArgs<E extends IpcEvent> = undefined extends IpcEvents[E] ? [payload?: IpcEvents[E]] : [payload: IpcEvents[E]];
/**
 * Push one event to one window. No guard of its own: a caller that may outlive its window checks
 * `isDestroyed()` (and catches) itself, exactly as it did before this helper existed.
 */
declare function sendToWindow<E extends IpcEvent>(wc: EventTarget, channel: E, ...[payload]: PayloadArgs<E>): void;
/** Push one event with transferred MessagePorts (they arrive in the listener's `event.ports`). */
declare function postToWindow<E extends IpcEvent>(wc: Pick<WebContents, 'postMessage'>, channel: E, payload: IpcEvents[E], transfer: MessagePortMain[]): void;
/** Push one event to every open window; a window torn down (or going away mid-send) is skipped. */
declare function broadcast<E extends IpcEvent>(channel: E, ...args: PayloadArgs<E>): void;

export { broadcast, postToWindow, sendToWindow };
