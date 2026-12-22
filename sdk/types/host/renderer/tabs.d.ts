import { ExtensionTabKind, ExtensionTabRef, TabPayloads } from '@host/renderer/tabKinds';

/** Open a new extension tab and focus it. */
declare function openTab<K extends ExtensionTabKind>(kind: K, payload: TabPayloads[K], options?: {
    title?: string;
    connectionId?: string;
    database?: string;
}): string;
/** Focus an open tab, leaving Home if it shows. */
declare function focusTab(tabId: string): void;
/** Every open extension tab of `kind`, in opening order. */
declare function listTabs<K extends ExtensionTabKind>(kind: K): ExtensionTabRef<K>[];
/** The payload of an open tab of `kind`, or undefined when it is closed or another kind. */
declare function readTabPayload<K extends ExtensionTabKind>(tabId: string, kind: K): TabPayloads[K] | undefined;
/** Rewrite an open tab's payload (saved with the tab). */
declare function updateTabPayload<K extends ExtensionTabKind>(tabId: string, kind: K, update: (payload: TabPayloads[K]) => TabPayloads[K]): void;
declare function renameTab(tabId: string, title: string): void;
/** Close tabs through the store, so every close guard and cleanup runs. */
declare function closeTabs(tabIds: readonly string[]): Promise<void> | void;
/** Remove tabs at once, with no close guard and no question (the section they sit in is going). */
declare function dropTabs(tabIds: readonly string[]): void;

export { closeTabs, dropTabs, focusTab, listTabs, openTab, readTabPayload, renameTab, updateTabPayload };
