import * as _host_shared_registry from '@host/shared/registry';
import { Registration, Disposable } from '@host/shared/registry';
import { LazyExoticComponent, ComponentType, ReactNode } from 'react';

/** Extension tab payloads, keyed by kind. Each extension adds its kind by declaration merging (D4). */
interface TabPayloads {
}
type ExtensionTabKind = keyof TabPayloads;
type ExtensionTabState = {
    [K in ExtensionTabKind]: {
        kind: K;
        payload: TabPayloads[K];
    };
}[ExtensionTabKind];
interface ExtensionTabEntry<K extends ExtensionTabKind = ExtensionTabKind> {
    readonly kind: K;
    readonly payload: TabPayloads[K];
}
interface TabViewProps<K extends ExtensionTabKind> {
    tabId: string;
    title?: string;
    isActive: boolean;
    payload: TabPayloads[K];
}
interface UnsavedEdits {
    count(tabId: string): number;
    /** "2 unsaved edits to an object (never applied)", for the question before closing. */
    describe(count: number): string;
    /**
     * Marks the tab in the sidebar while it holds any. `listener` is called when a count may have changed; what follows from
     * the payload alone needs no call. Without it the tab is not marked (a run that is going on is no unsaved work).
     */
    subscribe?(listener: () => void): () => void;
}
interface TabKindDef<K extends ExtensionTabKind = ExtensionTabKind> extends Registration {
    readonly id: K;
    readonly title: string;
    readonly component: LazyExoticComponent<ComponentType<TabViewProps<K>>>;
    /** The tab's icon; a kind whose tabs differ (a cluster object's kind) reads the payload. */
    icon(payload: TabPayloads[K]): ReactNode;
    /** Opening again focuses the open tab and keeps its payload (a new payload is ignored). */
    readonly singleton?: boolean;
    /** Kept mounted while open (a remount would lose live state); a function decides per tab. */
    readonly pinned?: boolean | ((payload: TabPayloads[K]) => boolean);
    /** Saved in tab sessions, the workspace snapshot and the cloud session; a function decides per tab (a live session is not). */
    readonly persisted?: boolean | ((payload: TabPayloads[K]) => boolean);
    /**
     * The section's own tab, like a database's Schema tab: opened first in its section without taking focus, never closed
     * by the user, and saved only with `persisted: true` (otherwise whoever shows the section opens it again).
     */
    readonly sticky?: boolean;
    /** `session`: the tab belongs to its connection and database (listed, saved and closed with them), not to the workspace. */
    readonly scope?: 'session';
    /** Mounted as soon as the tab is, not when it is first looked at (a restored pinned tab). */
    readonly mountsInBackground?: boolean;
    /** The view saves itself: Save sends it `editor-save` rather than saving the tab's SQL. */
    readonly ownsSave?: boolean;
    /** The tab itself holds the content (SQL, results, row edits, the linked document), not the payload or a store. */
    readonly holdsTabData?: boolean;
    /** Claims a legacy v1 flag record and returns its v2 payload, or undefined if not owned. */
    migrateV1?(raw: Readonly<Record<string, unknown>>): TabPayloads[K] | undefined;
    /** The sidebar section a tab of this kind is listed in (`<prefix>:<itemId>`); omitted or undefined, it sits in Workspace. */
    sectionKey?(payload: TabPayloads[K]): string | undefined;
    /** After a tab of this kind closed: put away what it held open (a live session). */
    onClosed?(payload: TabPayloads[K], tabId: string): void;
    /** The user gave the tab another name: rename what it shows with it. A document's tab renames its document instead. */
    onRenamed?(payload: TabPayloads[K], name: string, tabId: string): void;
    /** What the tab holds that closing it would throw away, asked about beside the result grid's unsaved rows. */
    readonly unsavedEdits?: UnsavedEdits;
    /** A tab on a remote host, not a database: the database console never shows under it. */
    readonly hidesDatabaseConsole?: boolean;
    /** The status bar's left side while a tab of this kind is active (instead of the database's). */
    readonly statusBar?: ComponentType<{
        tabId: string;
        payload: TabPayloads[K];
    }>;
}
interface UnrestorableTabRecord {
    readonly raw: Readonly<Record<string, unknown>>;
}
/** Discriminated union of all registered `TabKindDef<K>` variants, preserving per-kind payload typing. */
type AnyTabKindDef = {
    [K in ExtensionTabKind]: TabKindDef<K>;
}[ExtensionTabKind];
declare const tabKindRegistry: _host_shared_registry.Registry<AnyTabKindDef>;
/** Register an extension tab kind, preserving per-kind payload typing at call sites. */
declare function registerTabKind(def: AnyTabKindDef): Disposable;
/** Look up a registered extension tab kind definition by id. */
declare function getTabKind<K extends ExtensionTabKind>(kind: K): TabKindDef<K> | undefined;
/** Build a typed extension tab state record for `EditorTab.extension`. */
declare function makeExtensionTabState<K extends ExtensionTabKind>(kind: K, payload: TabPayloads[K]): ExtensionTabState;
/** Read `{ kind, payload }` safely even when `TabPayloads` is empty (`ExtensionTabKind` is `never`). */
declare function readExtensionTab(extension: ExtensionTabState): ExtensionTabEntry;
/** True when a tab is backed by the extension tab-kind registry. */
declare function isExtensionTab(tab: {
    extension?: ExtensionTabState;
}): boolean;
/** True when an extension tab belongs to its connection and database rather than to the workspace. */
declare function isSessionExtensionTab(tab: {
    extension?: ExtensionTabState;
}): boolean;
/** True when the open extension tab is of `kind`. */
declare function isTabOfKind(tab: {
    extension?: ExtensionTabState;
} | null | undefined, kind: ExtensionTabKind): boolean;
/** The payload of a tab of `kind`, or undefined for any other tab. */
declare function tabPayload<K extends ExtensionTabKind>(tab: {
    extension?: ExtensionTabState;
} | null | undefined, kind: K): TabPayloads[K] | undefined;
/** True when the tab's view handles Save itself (`TabKindDef.ownsSave`). */
declare function ownsTabSave(tab: {
    extension?: ExtensionTabState;
}): boolean;
/** True when the tab itself holds SQL, results and row edits (`TabKindDef.holdsTabData`). */
declare function holdsTabData(tab: {
    extension?: ExtensionTabState;
}): boolean;
/** An extension tab's kind's `unsavedEdits`, if it has one. */
declare function unsavedEditsOf(tab: {
    extension?: ExtensionTabState;
}): UnsavedEdits | undefined;
/** True when an extension tab's registered kind marks it as pinned in the mounted tab window. */
declare function isPinnedExtensionTab(tab: {
    extension?: ExtensionTabState;
}): boolean;
/** True when an extension tab's registered kind marks it as persisted across sessions. */
declare function isPersistedExtensionTab(tab: {
    extension?: ExtensionTabState;
}): boolean;
/** True when an extension tab is its section's own tab (`TabKindDef.sticky`). */
declare function isStickyExtensionTab(tab: {
    extension?: ExtensionTabState;
}): boolean;
/**
 * The kind a stored record names: its `extension.kind`, or for a 1.5.x record of an extension's kind, the kind its flag
 * stands for (main lists those flags with their extension, so the host names none of them). Core flags are not listed: a
 * core record whose state was lost is read as a query on purpose.
 */
declare function storedTabKind(raw: Readonly<Record<string, unknown>>): string | undefined;
/**
 * Normalize a stored tab record (from local sessions, workspace snapshot or cloud session) into the
 * current in-memory representation. Idempotent: normalizing twice gives the same result.
 */
declare function normalizeStoredTab(raw: Readonly<Record<string, unknown>>): Record<string, unknown>;
/** An open extension tab as a hook sees it. */
interface ExtensionTabRef<K extends ExtensionTabKind = ExtensionTabKind> {
    tabId: string;
    title: string;
    kind: K;
    payload: TabPayloads[K];
}
/** The extension tab behind `tab`, or undefined for any other tab. */
declare function extensionTabRef(tab: {
    id: string;
    title: string;
    extension?: ExtensionTabState;
}): ExtensionTabRef | undefined;
/** The sidebar section the extension tab's kind puts it in, if its kind has one. */
declare function extensionTabSectionKey(tab: {
    extension?: ExtensionTabState;
}): string | undefined;
/** True when the extension tab's kind says the database console never shows under it. */
declare function hidesDatabaseConsole(tab: {
    extension?: ExtensionTabState;
}): boolean;
/** The extension tab's status-bar view and what it is given, when its kind has one. */
declare function extensionStatusBar(tab: {
    id: string;
    extension?: ExtensionTabState;
}): ReactNode | undefined;
/** Tell the extension tab's kind that it closed. */
declare function notifyExtensionTabClosed(tab: {
    id: string;
    extension?: ExtensionTabState;
}): void;
/** Tell the extension tab's kind that the user renamed it. */
declare function notifyExtensionTabRenamed(tab: {
    id: string;
    extension?: ExtensionTabState;
}, name: string): void;

export { extensionStatusBar, extensionTabRef, extensionTabSectionKey, getTabKind, hidesDatabaseConsole, holdsTabData, isExtensionTab, isPersistedExtensionTab, isPinnedExtensionTab, isSessionExtensionTab, isStickyExtensionTab, isTabOfKind, makeExtensionTabState, normalizeStoredTab, notifyExtensionTabClosed, notifyExtensionTabRenamed, ownsTabSave, readExtensionTab, registerTabKind, storedTabKind, tabKindRegistry, tabPayload, unsavedEditsOf };
export type { AnyTabKindDef, ExtensionTabEntry, ExtensionTabKind, ExtensionTabRef, ExtensionTabState, TabKindDef, TabPayloads, TabViewProps, UnrestorableTabRecord, UnsavedEdits };
