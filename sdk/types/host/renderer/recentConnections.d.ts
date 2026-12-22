declare function readRecentConnectionIds(): string[];
declare function pushRecentConnectionId(connectionId: string, now?: number): void;
/**
 * Drop every trace of a connection from local storage. Called when a connection is
 * deleted so its id and the database names it touched don't linger on disk.
 */
declare function forgetConnection(connectionId: string): void;

export { forgetConnection, pushRecentConnectionId, readRecentConnectionIds };
