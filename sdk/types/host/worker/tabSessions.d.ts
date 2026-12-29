type TransactionState = 'none' | 'open' | 'failed';
/** How `TabSessions` handles the connections of one driver. */
interface TabSessionDriver<Client, Pool> {
    connect(pool: Pool): Promise<Client>;
    /** The transaction as the server reported it last. `failed`: the server accepts nothing but its end. */
    transactionOf(client: Client): TransactionState;
    /** Waits until `transactionOf` is current; false when the connection is gone. */
    awaitState(client: Client): Promise<boolean>;
    endTransaction(client: Client, how: 'COMMIT' | 'ROLLBACK'): Promise<unknown>;
    /** Gives a connection that nobody needs any more back to its pool. */
    release(client: Client): Promise<void>;
    /** Closes a connection, which makes the server roll its transaction back. */
    destroy(client: Client): void;
    /** Calls `onLost` when the connection fails or ends, until the returned function is called. */
    watch(client: Client, onLost: () => void): () => void;
    /** Lets `pool` open one connection more, or one less again: a kept one must not use up the places of everything else. */
    addPlaces(pool: Pool, count: 1 | -1): void;
}
interface SessionTarget<Client, Pool> {
    pool: Pool;
    /** The caller named no database: the tab stays on the connection it keeps, whichever pool that is from. */
    canStay?: boolean;
    /** Where in the database the statement runs (a schema). Empty or left out: the tab stays where it is. */
    place?: string;
    move?(client: Client): Promise<unknown>;
}
/**
 * What a statement left on its connection besides a transaction. `settings` are the user's to redo when the connection is
 * lost; a `trace` (the id of the last insert) is kept while it can be, and its loss is not worth an error.
 */
type LeftOnSession = 'nothing' | 'trace' | 'settings';
/** The connection of one statement. `finish` must be called once, whatever became of the statement. */
interface SessionLease<Client> {
    client: Client;
    /** The tab already kept this connection: its settings are the tab's own. */
    isHeld: boolean;
    /** Returns whether a transaction is open now. */
    finish(left: LeftOnSession): Promise<boolean>;
}
declare class TabSessions<Client, Pool> {
    private readonly driver;
    private readonly tabs;
    constructor(driver: TabSessionDriver<Client, Pool>);
    lease(tabId: string, target: SessionTarget<Client, Pool>): Promise<SessionLease<Client>>;
    /** Ends the transaction of a tab that is about to close. Throws when it could not be committed. */
    resolve(tabId: string, shouldCommit: boolean): Promise<void>;
    /** The tab is gone: what it kept is closed, which rolls back what it had not committed, and nothing is kept for it any more. */
    close(tabId: string): void;
    closeAll(): void;
    /** Closes the connections that idle tabs keep in `pool`; false, and nothing closed, when a tab has a transaction there. */
    endIdleIn(pool: Pool): boolean;
    private isInTransaction;
    private takeTurn;
    /** Lets go of a connection the next statement cannot run on, and throws when the user has to know. */
    private leaveUnusable;
    private connect;
    private moveToPlace;
    /** After a statement: keeps the connection for its tab, or gives it back. Returns whether a transaction is open. */
    private settle;
    private keep;
    private letGo;
    private discard;
}

export { TabSessions };
export type { LeftOnSession, SessionLease, SessionTarget, TabSessionDriver, TransactionState };
