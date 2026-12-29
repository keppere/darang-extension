import { QueryResult, FieldInfo } from '@shared/types/query.types';
import { QueryMode } from '@host/shared/dialects/queryExecution';
import { DialectId, ConnectionConfig } from '@shared/types/connection.types';
import { TunnelConfigKey } from '@host/renderer/tunnelSources';
import '../../chunks/core-Dzq6MAjG.js';
import { D as DisplayedTemporal } from '../../chunks/temporalDisplay-CBDMHVcW.js';
import '../../chunks/tabs.types-BwuLQEuk.js';
import '@shared/types/document.types';
import '@shared/types/planDiff.types';
import '@host/renderer/tabKinds';
import '../../chunks/temporal-BX8mcoCd.js';

interface ExecuteWidgetParams {
    connectionId: string;
    sql: string;
    database?: string;
    /** Unique per run. Keys the stream events. */
    runId: string;
    /** Rows kept per result; default 10_000. */
    maxRows?: number;
    mode?: QueryMode;
    targetIndex?: string;
}
interface WidgetQueryResult {
    rows: Record<string, unknown>[];
    fields: QueryResult['fields'];
    executionTimeMs: number;
    affectedRows?: number;
    /** More rows arrived than `maxRows`; the rest were dropped. */
    truncated: boolean;
    /** Rows the server streamed for the first result set (>= rows.length). */
    totalRows: number;
}

/**
 * The run of a query tab's statements, shared by the editor's Run button and the runtime.
 * This is the body that used to live inside `QueryEditor` (`executeStatements`,
 * `executeConsoleBlocks`): the parameter check, the destructive/production confirmation, the
 * connect-on-demand, the statement loop and the landing of results or the error on the tab.
 * The confirmation is part of the function, so no caller can run without it.
 */
/** What a run came to, for callers that want more than "it happened". */
interface RunSummary {
    ok: boolean;
    /** Rows of the result now showing (the first one of the run that has rows). */
    rowCount?: number;
    /** Rows changed, when the run was a write. */
    affectedRows?: number;
    error?: string;
    /**
     * Why a run that did not start did not: `busy` (this tab already has one in flight), `empty` (nothing
     * to run), `blocked` (an unfilled parameter, or a statement this connection refuses), `declined` (the
     * user said no to the confirmation), `not-connected`.
     */
    reason?: 'busy' | 'empty' | 'blocked' | 'declined' | 'not-connected' | 'no-tab';
}

/**
 * A registry of the live objects that mounted components expose to the runtime, keyed by tab id
 * (a query editor's imperative handle, a chart runner). A component registers in an effect
 * and unregisters in its cleanup, so StrictMode's mount, unmount, mount leaves exactly one entry.
 *
 * `whenMounted` is what lets a runtime function start from a tab that is not on screen: it
 * activates the tab (which mounts it) and waits here for the component to announce itself.
 */
interface MountRegistry<T> {
    /** Returns the function that unregisters this entry (a newer entry for the same key is left alone). */
    register: (key: string, value: T) => () => void;
    get: (key: string) => T | undefined;
    /** Resolves with the entry as soon as it exists, or `undefined` after `timeoutMs`. */
    whenMounted: (key: string, timeoutMs?: number) => Promise<T | undefined>;
}
declare function createMountRegistry<T>(): MountRegistry<T>;

interface ExportOptions {
    format: 'excel' | 'csv' | 'delimited' | 'sql' | 'json' | 'jsonl' | 'markdown';
    includeColumns: boolean;
    includeAutoIncrement: boolean;
    removeLinebreaks: boolean;
    fieldSeparator: string;
    encloser: string;
    lineTerminator: string;
    nullValue: string;
    tableName?: string;
    dialect?: DialectId;
    utf8Bom?: boolean;
    /** Put a `'` before a text cell that a spreadsheet would run as a formula (CSV and delimited text). On when left out. */
    guardsFormulas?: boolean;
    /**
     * Write date/time cells (and epoch-marked integers) the way the grid shows them, in the display zone.
     * Left out, they are written as the database holds them, which is what a re-import needs.
     */
    displayAs?: DisplayedTemporal;
}
declare function generateExportData(rows: Record<string, unknown>[], fields: FieldInfo[], options: ExportOptions): Promise<string | Uint8Array>;

type HostConnectionSummary = Pick<ConnectionConfig, 'id' | 'name' | 'dialect' | 'database' | 'environment'>;
/** Execute a read-only widget query against a connected database. */
declare function executeWidgetQuery(params: ExecuteWidgetParams): Promise<WidgetQueryResult>;
/** Cancel an in-flight widget query by run identifier. */
declare function cancelWidgetQuery(connectionId: string, runId: string): Promise<boolean>;
/** Reactively read the configured connection summaries (without secrets). */
declare function useHostConnections(): readonly HostConnectionSummary[];
/** Reactively read workspace-scoped connection summaries, always keeping any id in `keptIds`. */
declare function useHostScopedConnectionsKeeping(...keptIds: (string | undefined)[]): readonly HostConnectionSummary[];
/** Snapshot of all configured connection summaries (without secrets). */
declare function getHostConnections(): readonly HostConnectionSummary[];
/** Look up one configured connection summary by id. */
declare function getHostConnection(connectionId: string): HostConnectionSummary | undefined;
/** True when `connectionId` currently has an active connection. */
declare function isHostConnectionConnected(connectionId: string): boolean;
/** Reactively subscribe to per-connection status strings keyed by connection id. */
declare function useHostConnectionStatuses(): Readonly<Record<string, string | undefined>>;
/** Connect to `connectionId` silently (without taking sidebar focus). */
declare function connectHostConnection(connectionId: string): Promise<{
    status: string;
    error?: string;
}>;
/** List database names for `connectionId` through the IPC bridge. */
declare function listHostDatabases(connectionId: string): Promise<string[]>;
/** Trigger background schema loading for `(connectionId, database)`. */
declare function loadHostDatabaseSchema(connectionId: string, database: string): void;
/** Forget what was read of `database` and show what the server has now, after a pack created or dropped something in it. */
declare function refreshHostDatabaseSchema(connectionId: string, database: string): Promise<void>;
/** Run a read-only catalog/schema query through the IPC bridge (returns undefined if unavailable). */
declare function executeReadOnlyQuery(connectionId: string, sql: string, database?: string): Promise<{
    rows?: Array<Record<string, unknown>>;
} | undefined>;
/** Read the currently active connection and database id from host state. */
declare function getHostActiveConnection(): {
    connectionId: string | null;
    database: string | null;
};
/**
 * Whether a connection goes through the caller's host or cluster: `undefined` when it does not, else what its
 * tunnel reaches there (`namespace/service` on a cluster), when there is more to say than the host.
 */
type TunnelMatch = (config: ConnectionConfig) => {
    tunnelTarget?: string;
} | undefined;
/** A connection that goes through a tunnel, and what the tunnel reaches. */
interface TunnelledConnection extends HostConnectionSummary {
    tunnelTarget?: string;
}
/** The saved connections, and other kinds' items with a `route`, that go through a saved host's or cluster's tunnel. */
declare function connectionsTunnelledThrough(match: TunnelMatch): readonly TunnelledConnection[];
/** `connectionsTunnelledThrough`, kept current. `match` must be stable (a module function, or memoised). */
declare function useConnectionsTunnelledThrough(match: TunnelMatch | undefined): readonly TunnelledConnection[];
/** A saved host or cluster that another kind's item can be reached through (`KindItem.route`). */
interface TunnelHost {
    id: string;
    name: string;
    /** What it is, for a list that mixes them, or the name of the extension it needs. */
    kindLabel: string;
    /** The field of a `TunnelRoute` that names it. */
    configKey: TunnelConfigKey;
    /** Why no tunnel can go through it on this device now. */
    problem?: 'locked' | 'not-installed';
}
/**
 * The hosts and clusters to offer as a route: the selected workspace's, and `chosenId` wherever it is. Those of an
 * extension that is not installed are listed with that problem.
 */
declare function useTunnelHosts(chosenId?: string): readonly TunnelHost[];

export { cancelWidgetQuery, connectHostConnection, connectionsTunnelledThrough, createMountRegistry, executeReadOnlyQuery, executeWidgetQuery, generateExportData, getHostActiveConnection, getHostConnection, getHostConnections, isHostConnectionConnected, listHostDatabases, loadHostDatabaseSchema, refreshHostDatabaseSchema, useConnectionsTunnelledThrough, useHostConnectionStatuses, useHostConnections, useHostScopedConnectionsKeeping, useTunnelHosts };
export type { ExecuteWidgetParams, HostConnectionSummary, MountRegistry, RunSummary, TunnelHost, TunnelMatch, TunnelledConnection, WidgetQueryResult };
