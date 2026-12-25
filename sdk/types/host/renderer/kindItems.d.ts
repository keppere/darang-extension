import { DbEnvironment, TunnelRoute } from '@shared/types/connection.types';

/** One saved item of an extension kind (a remote host), as Home, the navigator and the assistant see it. */
interface KindItem {
    id: string;
    name: string;
    /** Beside the name: `user@host:2222`. */
    detail?: string;
    /** The workspaces it is in; none means Home's. */
    projects?: ReadonlyArray<{
        id: string;
        name: string;
    }>;
    /** Untagged counts as development. */
    environment?: DbEnvironment;
    /** The item's own switch against changes, for a kind that has one. */
    readOnly?: boolean;
    /** Its secrets are sealed under a master key this device has not unlocked: it cannot be saved. */
    locked?: boolean;
    /** The saved host or cluster it is reached through, for a kind whose items can be: that host or cluster lists it as a user. */
    route?: TunnelRoute;
    /** Whether a search text (lower-cased, trimmed, not empty) finds it. */
    matches: (query: string) => boolean;
}
/** A connection kind's saved items (`KindRendererPack.items`). */
interface KindItemsDef {
    /** Every saved item, in every workspace: the same array until one changes (read with `useSyncExternalStore`). */
    getItems: () => readonly KindItem[];
    subscribe: (onChange: () => void) => () => void;
    /** Read the saved items again (a sign-in, a key change, a sync, a renamed workspace). Never rejects. */
    load: () => Promise<void>;
    /** Save which workspaces an item is in, keeping everything else it holds. */
    setProjects: (id: string, projects: Array<{
        id: string;
        name: string;
    }>) => Promise<void>;
}

export type { KindItem, KindItemsDef };
