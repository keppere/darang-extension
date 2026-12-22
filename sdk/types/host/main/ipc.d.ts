import { ExtensionManifest } from '@host/shared/extension';
import { IpcChannel, IpcRequest, IpcResponse } from '@shared/types/ipc.types';
import { Disposable } from '@shared/extension-api/registry';

/**
 * Type-safe IPC handler registration helper.
 * Ensures req/res types match the channel definition in IpcChannels.
 */
declare function handle<C extends IpcChannel>(channel: C, handler: (req: IpcRequest<C>, event: Electron.IpcMainInvokeEvent) => Promise<IpcResponse<C>>): Disposable;

/**
 * `ipcMain.handle` for a channel that does not return the `{ success, data }` envelope. `A` is what the
 * listener declares it takes: these channels are outside `IpcChannels`, so the listener states it.
 */
declare function trustedHandle<A extends unknown[]>(channel: string, listener: (event: Electron.IpcMainInvokeEvent, ...args: A) => unknown): Disposable;

/** What an extension registers IPC with (`MainContext.ipc`). Same signatures as core's, limited to its own prefixes. */
interface ExtensionIpc {
    handle: typeof handle;
    trustedHandle: typeof trustedHandle;
}
/**
 * The IPC registration functions for one extension. A channel outside the manifest's `ipc.prefixes` throws at
 * registration (docs/EXTENSIONS_PLAN.md D6), so an extension can never answer a core channel or another extension's.
 * Every handler runs in the crash guard (docs/ARCHITECTURE_PLAN.md B2): a bug it throws turns the extension off for the
 * session, and its handlers refuse from then on.
 */
declare function createExtensionIpc(manifest: ExtensionManifest): ExtensionIpc;

export { createExtensionIpc };
export type { ExtensionIpc };
