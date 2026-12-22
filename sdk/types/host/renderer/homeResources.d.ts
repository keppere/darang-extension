import * as React from 'react';
import { ReactNode, ComponentType } from 'react';
import { MenuItem } from './ui.js';
import { DbEnvironment } from '@shared/types/connection.types';

type CardStatus = 'connected' | 'connecting' | 'error' | 'disconnected';

interface ResourceCardProps {
    icon: ReactNode;
    name: string;
    subtitle: string;
    /** For the e2e hooks: the kind id. */
    kind: string;
    /** What it is, for the accessible name ("cluster"). */
    kindLabel: string;
    environment?: DbEnvironment;
    color?: string;
    status: CardStatus;
    /** Why the status is what it is (the failed login's message), as the ball's tooltip. */
    statusDetail?: string;
    /** When it was last opened (epoch ms), and the time to measure that from. */
    lastOpenedAt?: number;
    now: number;
    onOpen: () => unknown;
    getMenuItems: () => MenuItem[];
}
/** A saved remote resource (an extension kind's item), laid out like a database connection's card. */
declare function ResourceCard({ icon, name, subtitle, kind, kindLabel, environment, color, status, statusDetail, lastOpenedAt, now, onOpen, getMenuItems }: ResourceCardProps): React.JSX.Element;
/** When a card's item was last opened (epoch ms), and the time to measure that from. */
interface UsedAt {
    lastOpenedAt?: number;
    now: number;
}

type Projects = Array<{
    id: string;
    name: string;
}>;
/**
 * The workspace entries of a card's context menu, shared by connections, remote hosts and clusters:
 * "Move to Workspace" (be in that one only), "Add to Workspace" (also be in it) and "Remove from
 * Workspace" (leave the one on screen). Empty when there is only one workspace to be in.
 *
 * An item that carries no project lives in Home's workspace, so that is the one shown as its
 * current one. Leaving the last workspace makes it unassigned, which also lists it in Home's.
 */
declare function workspaceMenuItems(current: ReadonlyArray<{
    id: string;
    name: string;
}> | undefined, save: (projects: Projects) => Promise<void> | void): MenuItem[];

/**
 * An extension kind's saved items on Home (remote hosts): its cards and the "connected first" order (the items
 * themselves, and their search, are `KindRendererPack.items`). Part of the kind's `KindRendererPack`.
 */
interface HomeResourceDef {
    /** The items in use right now, which sort first. */
    connectedIds: () => Iterable<string>;
    /** One item's card; renders nothing once the item is gone. */
    Card: ComponentType<{
        id: string;
    } & UsedAt>;
}

export { ResourceCard, workspaceMenuItems };
export type { CardStatus, HomeResourceDef, UsedAt };
