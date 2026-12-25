import { getConnectionCapabilities as getConnectionCapabilities$1 } from '../renderer/dialects.js';
import { ConnectionConfig, TunnelRoute } from '@shared/types/connection.types';
export { TunnelRoute } from '@shared/types/connection.types';
import '@host/shared/dialects/connection';

/** A tunnel main already listens on (a cluster's port-forward): the DB worker is handed only the socket. */
interface SocketTunnelHandle {
    socketPath: string;
    close(): void;
    /** What the far end said went wrong on the tunnel just now, if anything. */
    problem(): Promise<string | undefined>;
    /** Shown when the worker ended while the connection went through this tunnel. */
    lostMessage: string;
    /** The code a dropped-connection error gets once `problem()` explained it. */
    errorCode: string;
    /**
     * Whether the tunnel still leads anywhere, asked before each request. `closed`: what it goes through was closed
     * (its message says so); `reopened`: it was opened again since, so this tunnel is gone and a new one is needed.
     * Without it the tunnel counts as live.
     */
    state?(): SocketTunnelState;
}
type SocketTunnelState = {
    kind: 'live';
} | {
    kind: 'closed';
    message: string;
} | {
    kind: 'reopened';
};
/**
 * What opening gives back. `worker`: the DB worker opens the tunnel itself from `spec` (the tunnel chain and its
 * credentials, which never reach `config`); its opener is registered under the same provider id in the worker.
 * `socket`: main already listens.
 */
type OpenedDbTunnel = {
    via: 'worker';
    spec: unknown;
} | {
    via: 'socket';
    handle: SocketTunnelHandle;
};
interface DbTunnelProvider {
    /** Also the key of its worker-side opener, for `via: 'worker'`. */
    id: string;
    /** The connection test's step label (e.g. "Tunnel"). */
    label: string;
    appliesTo(config: ConnectionConfig): boolean;
    /**
     * With `via: 'worker'` it only looks up what the worker needs: it is asked again before each reuse of a leased tunnel,
     * which is replaced when the answer changed.
     */
    open(config: ConnectionConfig): Promise<OpenedDbTunnel>;
    /** Whether a failed connect is this tunnel's doing (its error code, or its message prefix), for the test steps. */
    ownsError(code: string | undefined, message: string): boolean;
}

/** The server a leased tunnel leads to, as the far end of the route knows it. */
interface TunnelTarget {
    host: string;
    port: number;
}
/** A borrowed tunnel. It says nothing about the host or cluster behind it. */
interface TunnelLease {
    /** Connect here instead of to the target: a private Unix socket, or a named pipe on Windows. */
    readonly socketPath: string;
    /**
     * Gives the tunnel back; the first call counts. With the error a request through it ended in, resolves to the error
     * to show: the tunnel's own words when the tunnel is what failed, else that error. Never rejects.
     */
    release(failure?: Error): Promise<Error | undefined>;
}
/**
 * Borrows a tunnel for one request. Ask again for each request: the host checks that the tunnel still leads somewhere
 * and shares it while it does. Rejects when there is no such route or it cannot be opened: never connect directly then.
 * A route into a cluster leads to the Service or pod it names, whatever `target` says: the caller checks that the
 * request belongs there.
 */
type LeaseTunnel = (source: TunnelRoute, target: TunnelTarget) => Promise<TunnelLease>;

/** The dialect of the connection a leased tunnel is opened with: no database, so no package registers it. */
declare const TUNNEL_LEASE_DIALECT = "tunnel-lease";
/** A dialect's connection capabilities. Published remote-host packages ask them before they open a tunnel, a leased one too. */
declare const getConnectionCapabilities: typeof getConnectionCapabilities$1;

export { TUNNEL_LEASE_DIALECT, getConnectionCapabilities };
export type { DbTunnelProvider, LeaseTunnel, OpenedDbTunnel, SocketTunnelHandle, TunnelLease, TunnelTarget };
