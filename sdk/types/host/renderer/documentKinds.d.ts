import * as _host_shared_registry from '@host/shared/registry';
import { Registration, Disposable } from '@host/shared/registry';
import { DashboardWidget } from '@shared/types/query.types';
import { ReactNode, ComponentType } from 'react';
import { MenuItem } from './ui.js';
import { DocumentKind, CloudDocument } from '@shared/types/document.types';
import { ExtensionTabKind, TabPayloads, ExtensionTabState } from '@host/renderer/tabKinds';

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
    readonly mode?: 'sql' | 'esql' | 'dsl';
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
interface HomeGroupProps {
    /** Lower-cased and trimmed. */
    search: string;
    /** Nothing else matches the search: the group says so when nothing of its own does either. */
    isAlone: boolean;
}
/** What Home shows of a kind beside its documents and folders. */
interface DocumentKindHome {
    /** The name of the place, in place of the kind's plural. */
    readonly label: string;
    /** Of the place; without it, the kind's own. */
    icon?(props?: DocumentKindIconProps): ReactNode;
    /** Called while Home draws, with the documents of the selected workspace: read each document once and keep it. */
    content(documents: readonly CloudDocument[]): HomeDocumentContent;
    /** What else can be made here, after the kind's own document. */
    newItems(): MenuItem[];
    /** Of its files' icon, which is 20 px otherwise. */
    readonly fileIconSize?: number;
    /** Drawn beneath the documents. */
    readonly Group?: ComponentType<HomeGroupProps>;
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
declare const documentKindUiRegistry: _host_shared_registry.Registry<AnyDocumentKindUi>;
/** Register renderer-side document-kind capabilities and UI hooks. */
declare function registerDocumentKindUi(def: AnyDocumentKindUi): Disposable;
/** Look up a registered document-kind UI definition by `DocumentKind` id. */
declare function getDocumentKindUi(id: string): AnyDocumentKindUi | undefined;
/** Look up a registered document-kind UI definition by its extension `tabKind`. */
declare function getDocumentKindUiByTabKind(tabKind: ExtensionTabKind): AnyDocumentKindUi | undefined;
/** Return all registered extension document-kind UI definitions in registration order. */
declare function listDocumentKindUi(): readonly AnyDocumentKindUi[];
/** Extract the cloud document id from an extension tab's state, if owned by a document-kind UI. */
declare function getExtensionTabDocId(extension: ExtensionTabState): string | undefined;
/** Extract the local file path from an extension tab's state, if owned by a document-kind UI. */
declare function getExtensionTabFilePath(extension: ExtensionTabState): string | undefined;
/** Subscribe to failed-save state changes across all registered extension document kinds. */
declare function subscribeDocumentKindSaveFailed(listener: () => void): () => void;
/** Subscribe to manual-save dirty state changes across all registered extension document kinds. */
declare function subscribeDocumentKindDirty(listener: () => void): () => void;

export { documentKindUiRegistry, getDocumentKindUi, getDocumentKindUiByTabKind, getExtensionTabDocId, getExtensionTabFilePath, listDocumentKindUi, registerDocumentKindUi, subscribeDocumentKindDirty, subscribeDocumentKindSaveFailed };
export type { AnyDocumentKindUi, DocumentFileMenuAction, DocumentFileMenuHost, DocumentKindHome, DocumentKindIconProps, DocumentKindUi, DocumentMenuAction, DocumentRefreshResult, DocumentRunnableItem, HomeDocumentContent, HomeDocumentEntry, HomeGroupProps };
