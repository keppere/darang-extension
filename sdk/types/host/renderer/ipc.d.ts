import { IpcChannel, IpcResponse } from '@shared/types/ipc.types';
import { IpcEvent, IpcEvents } from '@shared/types/ipc.events';
import { IpcInvokeArgs } from '@host/shared/ipc';

/** Call an extension's channel (its manifest's `ipc.prefixes`). Resolves with the data or throws the handler's error. */
declare function extensionInvoke<C extends IpcChannel>(channel: C, ...args: IpcInvokeArgs<C>): Promise<IpcResponse<C>>;
/** Listen to an extension's push event. Returns the unsubscribe. */
declare function onExtensionEvent<E extends IpcEvent>(event: E, callback: (payload: IpcEvents[E]) => void): () => void;
/**
 * Listen to an extension port event (`ipc.portEvents`): preload re-posts it into this window with its ports.
 * Only this window's own preload posts them; anything else (a framed page, a stray postMessage) is ignored. The
 * payload arrives as a window message, which any script in the page could post, so the callback narrows it itself.
 */
declare function onExtensionPort(event: IpcEvent, callback: (payload: unknown, ports: readonly MessagePort[]) => void): () => void;
/** False without the extension bridge (unit tests, a preload from an older build): nothing to call or hear. */
declare function extensionIpcAvailable(): boolean;

export { extensionInvoke, extensionIpcAvailable, onExtensionEvent, onExtensionPort };
