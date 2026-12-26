import { RendererExtension } from '@host/shared/extension';
import { Registration, Disposable } from '@host/shared/registry';
import { Logger } from '@shared/utils/logger';
import { RendererActivationReport } from '@host/shared/runtimePackages';
import { ExtensionTabKind, TabPayloads, ExtensionTabRef, AnyTabKindDef } from '@host/renderer/tabKinds';
import { DashboardWidget, DashboardWidgetOutput } from '@shared/types/query.types';
import { ReactNode, ComponentType, LazyExoticComponent } from 'react';
import { MenuItem } from './ui.js';
import { DocumentKind, CloudDocument } from '@shared/types/document.types';
import { AppEffectComponent } from '@host/renderer/appEffects';
import { ExtensionScope } from '@host/shared/scope';
import { AiActionHandler } from '@host/renderer/aiActions';
import { ExtensionAppAction } from '@shared/types/ai.types';
import { NotebookBlockDef } from '@host/renderer/notebookBlocks';
import { WidgetSourceDef } from '@host/renderer/widgetSources';
import { LauncherApp } from '@host/renderer/launcherApps';
import { DialectRendererPack } from '@host/renderer/dialectPacks';
import { ExtensionSharedContribution } from '@host/shared/sharedContributions';
import { SidebarSectionDef } from '@host/renderer/sidebarSections';
import { KindRendererPack } from '@host/renderer/kindPacks';

interface DocumentKindIconProps {
    readonly className?: string;
    readonly width?: string | number;
    readonly height?: string | number;
}
type DocumentMenuAction = 'reset-zoom' | 'undo' | 'redo' | 'delete' | 'selectAll';
interface DocumentFileMenuHost {
    getDocuments(): readonly CloudDocument[];
    loadDocuments(): Promise<void>;
    openCloudTab(docId: string, title: string, type: 'query' | DocumentKind, content: string, options?: {
        connectionId?: string;
        database?: string;
        mode?: 'view' | 'edit';
        viaParentDocId?: string;
    }): string;
}
interface DocumentFileMenuAction {
    readonly label: string;
    readonly iconKind?: 'edit';
    onClick(): void | Promise<void>;
}
interface DocumentRunnableItem {
    readonly sql: string;
    readonly connectionId?: string;
    readonly mode?: 'sql' | 'esql';
}
type DocumentRefreshResult = {
    readonly ok: true;
    readonly rowCount?: number;
    readonly affectedRows?: number;
    readonly itemCount?: number;
} | {
    readonly ok: false;
    readonly reason?: 'busy' | 'empty' | 'blocked' | 'declined' | 'not-connected' | 'no-tab';
    readonly error?: string;
};
/** A part of a document that Home lists as a file of its own, beside the kind's documents. */
interface HomeDocumentEntry {
    /** Unique among the entries of the kind. */
    readonly id: string;
    readonly name: string;
    /** In its tooltip. */
    readonly detail: string;
    readonly icon: ReactNode;
    readonly open: () => void;
    readonly remove: () => void;
    /** Its whole menu, Open and Delete too. */
    readonly menu: () => MenuItem[];
}
interface HomeDocumentContent {
    /** Documents that are not files of their own: what is in them is listed instead. */
    readonly hiddenIds: ReadonlySet<string>;
    /** Listed at the top level, outside the folders. */
    readonly entries: readonly HomeDocumentEntry[];
}
/** What Home shows of a kind beside its documents and folders. */
interface DocumentKindHome {
    /** The name of the place, in place of the kind's plural. */
    readonly label: string;
    /** Called while Home draws, with the documents of the selected workspace: read each document once and keep it. */
    content(documents: readonly CloudDocument[]): HomeDocumentContent;
    /** What else can be made here, after the kind's own document. */
    newItems(): MenuItem[];
    /** Drawn beneath the documents. A search is lower-cased and trimmed. */
    readonly Group?: ComponentType<{
        search: string;
    }>;
}
interface DocumentKindUi<K extends ExtensionTabKind = ExtensionTabKind> extends Registration {
    readonly id: DocumentKind;
    readonly tabKind: K;
    createTabPayload(docId: string, mode?: 'view' | 'edit'): TabPayloads[K];
    withMode?(payload: TabPayloads[K], mode: 'view' | 'edit'): TabPayloads[K];
    docIdFromPayload?(payload: TabPayloads[K]): string | undefined;
    filePathFromPayload?(payload: TabPayloads[K]): string | undefined;
    icon(props?: DocumentKindIconProps): ReactNode;
    readonly autosaves: boolean;
    readonly supportsManualSave: boolean;
    readonly initialCreateMode?: 'view' | 'edit';
    readonly readForAi?: boolean;
    readonly home?: DocumentKindHome;
    save?(tabId: string): Promise<void>;
    saveAs?(tabId: string): Promise<void>;
    isDirty?(tabId: string): boolean;
    subscribeDirty?(listener: () => void): () => void;
    saveFailed?(tabId: string): boolean;
    subscribeSaveFailed?(listener: () => void): () => void;
    discardFromSaved?(tabId: string, savedContent: string | null, source: 'file' | 'cloud' | 'unbound', context?: {
        defaultConnectionId?: string;
        defaultDatabase?: string;
    }): Promise<void> | void;
    fileMenuActions?(docId: string, docName: string, host: DocumentFileMenuHost): DocumentFileMenuAction[];
    aiConnectionIds?(tabId: string): string[];
    readAiContent?(tabId: string): Promise<string | undefined> | string | undefined;
    readAiTabWidgets?(tabId: string, domainEnabled: boolean): {
        readonly defaultConnectionId?: string;
        readonly widgets?: readonly DashboardWidget[];
    };
    getRunnableItems?(tabId: string, itemId?: string): DocumentRunnableItem[];
    refresh?(tabId: string, itemId?: string): Promise<DocumentRefreshResult>;
    onOpenedFromCloud?(tabId: string, title: string, content: string | null | undefined): void;
    confirmAndDelete?(docId: string, docName: string, options?: {
        fallbackTabId?: string;
        fallbackTabTitle?: string;
    }): Promise<boolean>;
    onDeleted?(tabId: string): Promise<void> | void;
    renameWithFlush?(tabIds: readonly string[], applyRename: () => Promise<void>): Promise<void>;
    onCloudRenamed?(docId: string, nextName: string, affectedTabIds: readonly string[]): void;
    onLocalRenamed?(tabId: string, nextName: string): void;
    onCloudDocumentsLoaded?(docs: readonly CloudDocument[]): void;
    onCloudDocumentChanged?(doc: CloudDocument): void;
    onCloudDocumentDeleting?(doc: CloudDocument): void;
    onMenuAction?(action: DocumentMenuAction): void;
}
/** Discriminated union of all registered `DocumentKindUi<K>` variants. */
type AnyDocumentKindUi = {
    [K in ExtensionTabKind]: DocumentKindUi<K>;
}[ExtensionTabKind];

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
