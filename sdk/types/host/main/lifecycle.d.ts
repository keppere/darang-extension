import { MainExtension } from '@host/shared/extension';
import { Logger } from '@shared/utils/logger';
import { ExtensionIpc } from '@host/main/ipc';
import { DbTunnelProvider, LeaseTunnel } from '@host/main/dbTunnels';
import { MainAi } from '@host/main/ai';
import { ForkOptions, UtilityProcess } from 'electron';
import { D as DialectMainPack } from '../../chunks/dialectPacks-IgNfFOnb.js';
import { KindCore } from '@host/shared/kinds/core';
import { C as CallDialectOp, O as OpenDialectStream, a as CloseDialectStream, S as StartDialectJob } from '../../chunks/dialectStreams-8puBaKq1.js';
import { ExtensionSharedContribution } from '@host/shared/sharedContributions';
import { Disposable } from '@host/shared/registry';
import '@host/shared/dialects';
import '@host/main/dialects';
import '@shared/types/ipc.events';

interface ExtensionWorkers {
    /** Starts the utility process the manifest's `workers` names `name`. */
    fork(name: string, options?: ForkOptions): UtilityProcess;
}

/**
 * What a connection-kind package gives the main process through `ctx.kinds.register` (the host's design notes,
 * decision 14). Its core is all main reads about the kind before a session exists; its sessions, tunnels and the
 * assistant's access and tools are registered through `ctx.ipc`, `ctx.tunnels` and `ctx.ai`, which load their modules lazily.
 */
interface KindMainPack {
    readonly core: KindCore;
}

interface MainContext {
    log: Logger;
    ipc: ExtensionIpc;
    sessions: {
        onCloseAll(closeAll: () => void): Disposable;
    };
    /** `register` provides a way for connections to reach their server; `lease` borrows one for a request. */
    tunnels: {
        register(provider: DbTunnelProvider): Disposable;
        lease: LeaseTunnel;
    };
    /** The assistant's access to the extension's kind and its tools for it. */
    ai: MainAi;
    /** Starts the extension's utility processes (the manifest's `workers`). */
    workers: ExtensionWorkers;
    /**
     * A dialect package registers its dialect, calls its dialect ops, opens
     * MessagePort streams and starts its jobs on open connections of the dialects it registered.
     */
    dialects: {
        register(pack: DialectMainPack): Disposable;
        callOp: CallDialectOp;
        openStream: OpenDialectStream;
        closeStream: CloseDialectStream;
        startJob: StartDialectJob;
    };
    /** A connection-kind package registers its kind, first thing in `activate`. */
    kinds: {
        register(pack: KindMainPack): Disposable;
    };
    /** Registers shared document-kind, AI catalog and launcher contributions. */
    shared: {
        register(contribution: ExtensionSharedContribution): Disposable;
    };
}
/** The parts of a `MainContext` built per extension by the caller (main.ts; tests pass fakes). */
type MainContextParts = Omit<MainContext, 'log'>;
/** The boot-crash counts an activation updates (`packages/bootCrashes.ts`). */
interface ActivationCrashCounter {
    beforeActivate(extension: {
        id: string;
        label: string;
    }): void;
    activated(id: string): void;
}
/**
 * Activate main-process extensions sequentially in registration order, appending each one that activated to
 * `activated` (the list quit deactivates, so an extension that never started is never stopped). One that throws is
 * turned off for the session (logged, and the renderer shows a notice) and left out; the
 * others still activate. `counter` counts the activations that never returned, across starts.
 */
declare function activateMainExtensions(list: readonly MainExtension<MainContext>[], activated: MainExtension<MainContext>[], contextFor: (ext: MainExtension<MainContext>) => MainContextParts, counter?: ActivationCrashCounter): Promise<void>;
/** Run one extension's `deactivate`, bounded by `timeoutMs`; a throw or a timeout is logged, never rethrown. */
declare function deactivateOneMainExtension(ext: MainExtension<MainContext>, timeoutMs?: number): Promise<void>;
/** Deactivate main-process extensions in reverse order, bounding each with a timeout. */
declare function deactivateMainExtensions(list: readonly MainExtension<MainContext>[], timeoutMs?: number): Promise<void>;
/**
 * Build the `before-quit` step that deactivates extensions once before quitting. It returns true while it holds the
 * quit back, so the caller runs its own cleanups only on the pass that really quits (otherwise they would run before
 * the extensions stop, and again when `quit()` fires `before-quit` a second time). `list` is read at quit time.
 */
declare function createQuitGuard(list: readonly MainExtension<MainContext>[], quit: () => void, timeoutMs?: number): (event: {
    preventDefault(): void;
}) => boolean;

export { activateMainExtensions, createQuitGuard, deactivateMainExtensions, deactivateOneMainExtension };
export type { ActivationCrashCounter, MainContext, MainContextParts };
