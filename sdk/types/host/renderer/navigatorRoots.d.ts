import { ReactNode } from 'react';
import { ConnectionConfig } from '@shared/types/connection.types';
import { MenuItem } from './ui.js';

/**
 * A connection kind's root in the navigator, listing its saved items (`KindRendererPack.items`). Its label and icon are
 * the kind's (`KindRendererPack.input`); the kind's core says it has one (`KindCore.navigatorRoot`).
 */
interface NavigatorRootDef {
    /** Open the item (a terminal on the host). False when it could not be opened. */
    open: (id: string) => boolean;
    /** The item's context menu, wherever it is listed (Explorer, search). */
    itemMenu: (id: string) => MenuItem[];
    /** The root's context menu ("New host…"). */
    rootMenu: () => MenuItem[];
}
/** Target passed to a dialect pack's database child when opened from the navigator. */
interface DatabaseChildTarget {
    readonly connectionId: string;
    readonly database: string;
    readonly config?: ConnectionConfig;
}
/**
 * A leaf row a dialect pack adds under each database in the navigator (after entity folders or schemas, before
 * database tools).
 */
interface DatabaseChildDef {
    readonly id: string;
    readonly label: string;
    /** Optional secondary text beside the row label. */
    readonly detail?: string;
    /** Icon rendered at `size` px for navigator rows. */
    readonly icon: (size: number) => ReactNode;
    /** Opens this child for the given connection and database. */
    open(target: DatabaseChildTarget): void;
    /**
     * Whether the row shows for this connection and database (absent: always), such as a tool only one connection mode
     * has, or one that lives in a single database.
     */
    visible?(config: ConnectionConfig, database: string): boolean;
}

export type { DatabaseChildDef, DatabaseChildTarget, NavigatorRootDef };
