import { RendererExtension } from '@host/shared/extension';
import { Disposable } from '@host/shared/registry';
import { Logger } from '@shared/utils/logger';
import { RendererActivationReport } from '@host/shared/runtimePackages';
import { ExtensionTabRef, AnyTabKindDef, ExtensionTabKind, TabPayloads } from '@host/renderer/tabKinds';
import { AnyDocumentKindUi } from '@host/renderer/documentKinds';
import { AppEffectComponent } from '@host/renderer/appEffects';
import { ExtensionScope } from '@host/shared/scope';
import { AiActionHandler } from '@host/renderer/aiActions';
import { LazyExoticComponent, ComponentType } from 'react';
import { DashboardWidgetOutput } from '@shared/types/query.types';
import { ExtensionAppAction } from '@shared/types/ai.types';
import { NotebookBlockDef } from '@host/renderer/notebookBlocks';
import { WidgetSourceDef } from '@host/renderer/widgetSources';
import { LauncherApp } from '@host/renderer/launcherApps';
import { DialectRendererPack } from '@host/renderer/dialectPacks';
import { ExtensionSharedContribution } from '@host/shared/sharedContributions';
import { SidebarSectionDef } from '@host/renderer/sidebarSections';
import { KindRendererPack } from '@host/renderer/kindPacks';

type KeyOwner = () => boolean;

type MenuActionHandler = () => void | Promise<void>;

interface ResultVisualizerProps {
    readonly isOpen: boolean;
    readonly onClose: () => void;
    readonly output: DashboardWidgetOutput;
    readonly sql: string;
    readonly connectionId: string;
    readonly database?: string;
    readonly bottomOffset?: number;
}
type LazyResultVisualizerComponent = LazyExoticComponent<ComponentType<ResultVisualizerProps>>;

/**
 * Asked before tabs close (a live terminal, a running transfer). Returns true when it took the close over: the caller
 * returns at once, and the guard calls `proceed` itself if the user agrees. False closes as usual.
 */
type TabCloseGuard = (closing: readonly ExtensionTabRef[], proceed: () => void) => boolean;

interface OpenExtensionTabOptions {
    readonly title?: string;
    readonly filePath?: string;
    readonly connectionId?: string;
    readonly database?: string;
}
interface RendererContext {
    log: Logger;
    tabKinds: {
        register(def: AnyTabKindDef): Disposable;
    };
    tabs: {
        open<K extends ExtensionTabKind>(kind: K, payload: TabPayloads[K], options?: OpenExtensionTabOptions): string;
        /** Asked before tabs close; one guard per extension (`tabCloseGuards.ts`). */
        guardClose(guard: TabCloseGuard): Disposable;
    };
    launcherApps: {
        register(app: LauncherApp): Disposable;
    };
    documentKinds: {
        register(def: AnyDocumentKindUi): Disposable;
    };
    appEffects: {
        register(component: AppEffectComponent): Disposable;
    };
    keyOwnership: {
        register(isOwner: KeyOwner): Disposable;
    };
    aiActions: {
        register<K extends ExtensionAppAction['type']>(type: K, handler: AiActionHandler<K>): Disposable;
    };
    menuActions: {
        register(id: string, handler: MenuActionHandler): Disposable;
    };
    /** Blocks for notebooks (`notebookBlocks.tsx`). */
    notebookBlocks: {
        register(def: NotebookBlockDef): Disposable;
    };
    /** Where widgets can get rows from (`widgetSources.tsx`). */
    widgetSources: {
        register(def: WidgetSourceDef): Disposable;
    };
    resultVisualizer?: {
        register(component: LazyResultVisualizerComponent): Disposable;
    };
    /** A dialect package registers its dialect. */
    dialects: {
        register(pack: DialectRendererPack): Disposable;
    };
    /** Sidebar sections of tabs that belong to no connection kind (`sidebarSections.ts`). */
    sidebarSections: {
        register(section: SidebarSectionDef): Disposable;
    };
    /** A connection-kind package registers its kind, first thing in `activate`. */
    kinds: {
        register(pack: KindRendererPack): Disposable;
    };
    /** Registers shared document-kind, AI catalog and launcher contributions. */
    shared: {
        register(contribution: ExtensionSharedContribution): Disposable;
    };
}
/** Dispose what the extension registered in the window and forget its scope; true when it had one. */
declare function disposeRendererScope(id: string): boolean;
/** What the extension registered in the renderer, to dispose it as one (undefined before it activates). */
declare function rendererScopeOf(id: string): ExtensionScope | undefined;
/**
 * Activate a single renderer extension synchronously under the B2 crash guard, appending its outcome
 * to `report`. Shared by startup activation (`activateRendererExtensions`) and lazy activation
 * (`RendererActivationHost`).
 */
declare function activateOneRendererExtension(ext: RendererExtension<RendererContext>, report: RendererActivationReport): boolean;
/**
 * Activate renderer extensions synchronously in registration order. One that throws is logged and left out, and the
 * others still activate; the report tells main which, for its notice and boot-crash
 * counts. Ids in `skip` (their main half crashed this session) are not activated at all.
 */
declare function activateRendererExtensions(list: readonly RendererExtension<RendererContext>[], skip?: ReadonlySet<string>): RendererActivationReport;

export { activateOneRendererExtension, activateRendererExtensions, disposeRendererScope, rendererScopeOf };
export type { OpenExtensionTabOptions, RendererContext };
