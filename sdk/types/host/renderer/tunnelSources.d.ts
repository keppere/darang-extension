import { ComponentType } from 'react';
import { DbDraft, SectionProps } from './connectionDialog.js';
import 'lucide-react';
import '@shared/types/connection.types';
import '@host/shared/kinds/core';
import '@shared/types/connectionTest.types';

/** The fields of a saved connection that hold a tunnel, one per source. */
declare const TUNNEL_CONFIG_KEYS: readonly ["sshTunnel", "kubeTunnel"];
type TunnelConfigKey = (typeof TUNNEL_CONFIG_KEYS)[number];
/**
 * A way for a database connection to reach its server (a saved host, a cluster), in the connection dialog's Tunnel section.
 * Part of the kind's `KindRendererPack`.
 */
interface TunnelSourceDef {
    /** The draft's field: it is set while this source is chosen, and the other sources' are not. */
    configKey: TunnelConfigKey;
    /** The option in "Reach this database". */
    optionLabel: string;
    /** What choosing the source fills in. */
    start: (draft: DbDraft) => Pick<DbDraft, TunnelConfigKey>;
    /** What to fill in, once the source is chosen. */
    Fields: ComponentType<SectionProps<DbDraft>>;
    /** The section's line in the rail, while the source is chosen. */
    summary: (draft: DbDraft) => string;
    /** The saved item the server's host and port are resolved on (not given when a tunnel ends at a named target). */
    dialsFrom?: (draft: DbDraft) => string | undefined;
    /** For a source whose items can be created on the way (`ctx.createItem`): offered when the connection is then discarded. */
    discardCreated?: {
        title: (count: number) => string;
        message: (names: readonly string[]) => string;
        remove: (id: string) => Promise<void>;
    };
}

export { TUNNEL_CONFIG_KEYS };
export type { TunnelConfigKey, TunnelSourceDef };
