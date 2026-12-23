/**
 * A fresh private endpoint to listen on, and how to clean it up afterwards: a Unix socket in a directory only this
 * user can enter, or a randomly named Windows pipe. Never a TCP port — any local process, and any other user, could
 * use one of those. Shared by every tunnel (each kind's port-forward) that hands a database adapter a `tunnelSocketPath`.
 */
declare function privateEndpoint(): {
    path: string;
    cleanup: () => void;
};

export { privateEndpoint };
