import { DocumentKind, CloudDocument, CloudDocumentType, FolderTreeData } from '@shared/types/document.types';
import { QueryMode } from '@host/shared/dialects/queryExecution';
import { DocumentConflictEvent } from '@shared/types/ipc.events';
import { MenuItem } from './ui.js';
import { E as EditorTab } from '../../chunks/tabs.types-BwuLQEuk.js';
import { ExtensionTabState, ExtensionTabKind, TabPayloads } from '@host/renderer/tabKinds';
import 'react';
import '@shared/types/query.types';
import '@shared/types/connection.types';
import '@shared/types/planDiff.types';

/** A saved query is a document too, but no extension's kind. */
type SavedDocumentKind = DocumentKind | 'query';
interface SavedDocument {
    id: string;
    name: string;
    kind: SavedDocumentKind;
}

interface DocumentFlusherLabel {
    singular: string;
    plural: string;
}
interface DocumentFlusher {
    /** Unique id for this document kind (e.g. 'canvas'). */
    id: string;
    /** Human-readable label used in close-failure prompts. */
    label: DocumentFlusherLabel;
    /** Whether this flusher owns `tab`. */
    ownsTab: (tab: EditorTab) => boolean;
    /** Whether `tabId` currently has unsaved or pending edits (even if not mounted). */
    hasPendingTab: (tabId: string) => boolean;
    /** Flush pending edits for one tab. Rejects if saving fails. */
    flushTab: (tabId: string) => Promise<void>;
    /** Flush all pending or dirty documents owned by this flusher (including unmounted ones). */
    flushAll: () => Promise<void>;
    /** Cancel pending timers and release per-tab state when a tab is closed. */
    releaseTab?: (tabId: string) => void;
}
/** Register a document flusher by its `id`. Returns an unregister callback. */
declare function registerDocumentFlusher(flusher: DocumentFlusher): () => void;

interface HostDocumentTab {
    readonly id: string;
    readonly title: string;
    readonly connectionId: string;
    readonly database?: string;
    readonly cloudDocumentId?: string;
    readonly viaParentDocId?: string;
    readonly filePath?: string;
    readonly extension?: ExtensionTabState;
    /** The language of a query tab, when it is not the first one of its dialect. */
    readonly queryMode?: QueryMode;
    /** The index a request of the tab works on when it names none. */
    readonly targetIndex?: string;
}
interface CreateCloudDocumentInput {
    readonly name: string;
    readonly type: CloudDocumentType;
    readonly content: string;
    readonly connectionId?: string;
    readonly database?: string;
    readonly id?: string;
}
interface UpdateCloudDocumentInput {
    readonly id: string;
    /** Left out, the document keeps its name, so a save of the content cannot undo a rename. */
    readonly name?: string;
    readonly content: string;
    readonly connectionId?: string;
    readonly database?: string;
    /** The text the editor last loaded or saved: when the stored text differs, the save is merged into it. */
    readonly baseContent?: string;
}
interface CloudSyncState {
    readonly documents: readonly CloudDocument[];
    readonly hasLoaded: boolean;
    readonly loading: boolean;
    readonly error: string | null;
}
declare function useAuthLoading(): boolean;
declare function useHostTabs(): readonly HostDocumentTab[];
declare function useCloudDocuments(): readonly CloudDocument[];
/** Saved cloud documents scoped to the selected workspace (for extension pickers). */
declare function useScopedCloudDocuments(): readonly CloudDocument[];
/** The same, read now. */
declare function getScopedCloudDocuments(): readonly CloudDocument[];
declare function getHostCloudDocuments(): readonly CloudDocument[];
declare function useCloudHasLoaded(): boolean;
declare function useCloudDocumentById(docId: string): CloudDocument | undefined;
declare function getHostTabs(): readonly HostDocumentTab[];
declare function useHostTab(tabId: string): HostDocumentTab | undefined;
declare function useHostTabByDocId(docId: string): HostDocumentTab | undefined;
declare function useHostTabsSummary<T>(selector: (tabs: readonly HostDocumentTab[]) => T): T;
declare function openHostExtensionTab<K extends ExtensionTabKind>(kind: K, payload: TabPayloads[K], options?: {
    title?: string;
    filePath?: string;
}): string;
declare function useCloudDocumentsAndFolders(): {
    readonly documents: readonly CloudDocument[];
    readonly folderTree: FolderTreeData | null;
};
declare function useActiveHostTabId(): string | null;
declare function getActiveHostTabId(): string | null;
declare function focusHostTab(tabId: string): void;
declare function setHostTabFilePath(tabId: string, filePath: string | undefined): void;
declare function openHostCloudDocumentTab(docId: string, title: string, type: 'query' | DocumentKind, content: string, options?: {
    connectionId?: string;
    database?: string;
    mode?: 'view' | 'edit';
    viaParentDocId?: string;
}): string;
declare function updateHostTabConnectionAndDatabase(tabId: string, connectionId: string, database: string): void;
declare function setHostTabSaved(tabId: string): void;
declare function closeHostTab(tabId: string): void;
declare function updateHostExtensionTabPayload<K extends ExtensionTabKind>(tabId: string, kind: K, updater: (prev: TabPayloads[K]) => TabPayloads[K]): void;
declare function createCloudDocumentInStore(name: string, type: CloudDocumentType, content?: string, connectionId?: string, database?: string): Promise<CloudDocument | null>;
declare function deleteHostCloudDocument(docId: string, options?: {
    fallbackTabId?: string;
}): Promise<void>;
declare function useCloudSyncStatus(): {
    readonly hasLoaded: boolean;
    readonly error: string | null;
};
declare function getHostDocumentTab(tabId: string): HostDocumentTab | undefined;
declare function listHostExtensionTabs(kind: ExtensionTabKind): readonly HostDocumentTab[];
declare function isHostExtensionTabOpen(tabId: string, kind: ExtensionTabKind): boolean;
declare function renameHostTab(tabId: string, title: string): void;
declare function setHostTabCloudDocumentId(tabId: string, docId: string): void;
/** Atomically switch an existing document tab to point at another cloud document. */
declare function switchHostTabCloudDocument(tabId: string, docId: string, title: string, options?: {
    connectionId?: string;
    database?: string;
    viaParentDocId?: string;
}): void;
declare function getCloudSyncState(): CloudSyncState;
declare function loadCloudDocuments(): Promise<void>;
declare function upsertCloudDocument(doc: CloudDocument, opts?: {
    clearError?: boolean;
}): void;
declare function isCloudDocumentBeingDeleted(docId: string): boolean;
/** Deleted in this window, or about to be. False again when the delete failed or the document is back. */
declare function isCloudDocumentDeletedHere(docId: string): boolean;
declare function isHostSwitchingWorkspace(): boolean;
declare function isHostSyncOrAuthBusy(): boolean;
/** The same for a component: it renders again when that ends, which no document or tab has to change for. */
declare function useHostSyncOrAuthBusy(): boolean;
declare function createCloudDocumentRecord(input: CreateCloudDocumentInput): Promise<CloudDocument>;
declare function updateCloudDocumentRecord(input: UpdateCloudDocumentInput): Promise<CloudDocument>;
declare function pushDocumentConflictNotice(event: DocumentConflictEvent): void;

/** The menu items that rename and delete a saved document, with the host's questions. */
declare function documentChangeItems(document: SavedDocument): MenuItem[];

export { closeHostTab, createCloudDocumentInStore, createCloudDocumentRecord, deleteHostCloudDocument, documentChangeItems, focusHostTab, getActiveHostTabId, getCloudSyncState, getHostCloudDocuments, getHostDocumentTab, getHostTabs, getScopedCloudDocuments, isCloudDocumentBeingDeleted, isCloudDocumentDeletedHere, isHostExtensionTabOpen, isHostSwitchingWorkspace, isHostSyncOrAuthBusy, listHostExtensionTabs, loadCloudDocuments, openHostCloudDocumentTab, openHostExtensionTab, pushDocumentConflictNotice, registerDocumentFlusher, renameHostTab, setHostTabCloudDocumentId, setHostTabFilePath, setHostTabSaved, switchHostTabCloudDocument, updateCloudDocumentRecord, updateHostExtensionTabPayload, updateHostTabConnectionAndDatabase, upsertCloudDocument, useActiveHostTabId, useAuthLoading, useCloudDocumentById, useCloudDocuments, useCloudDocumentsAndFolders, useCloudHasLoaded, useCloudSyncStatus, useHostSyncOrAuthBusy, useHostTab, useHostTabByDocId, useHostTabs, useHostTabsSummary, useScopedCloudDocuments };
export type { CloudSyncState, CreateCloudDocumentInput, DocumentFlusher, HostDocumentTab, UpdateCloudDocumentInput };
