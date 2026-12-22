import { ReactNode } from 'react';
import { DbEnvironment } from '@shared/types/connection.types';
import { MenuItem } from './ui.js';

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
    status: ConnectionStatus;
    Icon: (props: {
        width?: number;
        height?: number;
    }) => ReactNode;
    /** Whether the saved item exists, so its menus can be offered. */
    exists: boolean;
}
/**
 * The sidebar section an extension kind's tabs are grouped under, one per item with a tab open (a remote host).
 * Part of the kind's `KindRendererPack`; the tab kinds' `sectionKey` returns
 * `prefix + id`.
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
}
interface SidebarHeaderAction {
    /** Its tooltip. */
    title: string;
    ariaLabel: string;
    icon: ReactNode;
    run: () => void;
}

export type { SidebarHeaderAction, SidebarSectionDef, SidebarSectionHeader };
