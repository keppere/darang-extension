import { ConnectionConfig } from '@shared/types/connection.types';
export { g as getConnectionCapabilities } from '../../chunks/registry-ok3KIaw2.js';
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
    open(config: ConnectionConfig): Promise<OpenedDbTunnel>;
    /** Whether a failed connect is this tunnel's doing (its error code, or its message prefix), for the test steps. */
    ownsError(code: string | undefined, message: string): boolean;
}

export type { DbTunnelProvider, OpenedDbTunnel, SocketTunnelHandle };
