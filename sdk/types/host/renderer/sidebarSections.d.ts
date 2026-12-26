import * as _host_shared_registry from '@host/shared/registry';
import { Disposable } from '@host/shared/registry';
import { ReactNode, ComponentType } from 'react';
import { DbEnvironment } from '@shared/types/connection.types';
import { MenuItem } from './ui.js';
import { ExtensionTabState } from '@host/renderer/tabKinds';

/** Whether a connection is up — `ConnectionState['status']`. */
type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

/** What the header row of one extension section shows (a remote host). */
interface SidebarSectionHeader {
    /** Its name, or a placeholder until the saved item is loaded (or after it was deleted with tabs still open). */
    name: string;
    /** Beside the name in the mono font: `user@host:2222`. Empty when unknown. */
    detail: string;
    /** In the row's tooltip instead of `detail` (a cluster shows its namespace and names its API server here). */
    hint?: string;
    /** A production item carries its badge beside the name. */
    environment?: DbEnvironment;
    /** Omitted for an item that nothing is connected to (a document): the header then shows no status. */
    status?: ConnectionStatus;
    Icon: (props: {
        width?: number;
        height?: number;
    }) => ReactNode;
    /** Whether the saved item exists, so its menus can be offered. */
    exists: boolean;
}
/** An open tab of a section, as the section's own `Rows` sees it. */
interface SidebarSectionTab {
    readonly id: string;
    readonly title: string;
    readonly extension?: ExtensionTabState;
}
interface SidebarSectionRowsProps {
    id: string;
    /** Every open tab of the section, in the order they are listed. */
    tabs: readonly SidebarSectionTab[];
    /** The one in front; none while Home shows. */
    activeTabId: string | null;
    /**
     * The host's own row for one of the tabs, with its icon, menu, rename and close button. `label` is shown in place of
     * the tab's title, where the section says what the tab belongs to already, and `icon` in place of its kind's.
     */
    renderTabRow: (tabId: string, options?: {
        label?: string;
        icon?: ReactNode;
    }) => ReactNode;
}
/**
 * The sidebar section tabs of an extension are grouped under, one per item with a tab open (a remote host). A connection
 * kind has it in its `KindRendererPack`, anything else registers it with `ctx.sidebarSections`; the tab kinds' `sectionKey`
 * returns `prefix + id`.
 */
interface SidebarSectionDef {
    prefix: string;
    /** What it is, for the header's accessible name ("Remote host"). */
    kindLabel: string;
    /** Closing the whole section, in the close menu's words ("this host"). */
    closeLabel: string;
    /** A hook: the header of the section for `id`. */
    useHeader: (id: string) => SidebarSectionHeader;
    /** The tabs that can be opened on it, for the "+" button and the head of the context menu. */
    openItems: (id: string, options: {
        verb: boolean;
    }) => MenuItem[];
    /** More context-menu items, between the open items and the close items ("Edit host…"). */
    menuItems: (id: string) => MenuItem[];
    /** One button in the header instead of "+" (a cluster's "Browse"). */
    headerAction?: (id: string, name: string) => SidebarHeaderAction;
    /**
     * Closing the whole section, when it is more than closing its tabs (a cluster disconnects, and drops its own tab that a
     * plain close never removes). It asks the close guards itself. Without it, the section's tabs are closed.
     */
    close?: (id: string) => void | Promise<void>;
    /** Opens the section's own tab (`TabKindDef.sticky`) when a restored section is missing it. */
    ensureOwnTab?: (id: string) => void;
    /** Draws the rows beneath the header, in place of one plain row per tab. It has to show every tab somewhere. */
    Rows?: ComponentType<SidebarSectionRowsProps>;
}
interface SectionEntry {
    readonly id: string;
    readonly section: SidebarSectionDef;
}
declare const sidebarSectionRegistry: _host_shared_registry.Registry<SectionEntry>;
/** A section that belongs to no connection kind. Its prefix is its id. */
declare const registerSidebarSection: (section: SidebarSectionDef) => Disposable;
/** The sections extensions registered beside those of the connection kinds, in the order they came. */
declare const registeredSidebarSections: () => readonly SidebarSectionDef[];
interface SidebarHeaderAction {
    /** Its tooltip. */
    title: string;
    ariaLabel: string;
    icon: ReactNode;
    run: () => void;
}

export { registerSidebarSection, registeredSidebarSections, sidebarSectionRegistry };
export type { SidebarHeaderAction, SidebarSectionDef, SidebarSectionHeader, SidebarSectionRowsProps, SidebarSectionTab };
