// The connections that tabs keep. A statement normally runs on any connection of the pool; one that leaves a transaction
// open, or a setting behind, keeps its connection for its tab, so no other tab, save or catalog read runs on it.
import type { Pool, PoolClient } from 'pg';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/worker/log';
import { leavesSessionState } from './sessionState';

declare module 'pg' {
  interface ClientBase {
    /** Missing in `@types/pg`: idle, in a transaction, in a failed one, or null before the server said so. */
    getTransactionStatus(): 'I' | 'T' | 'E' | null;
    /** Missing in `@types/pg`: false from the start of a statement until the server is done with it. */
    readyForQuery: boolean;
  }
}

const log = rootLog.child('postgresql-tab-sessions');

export interface SessionTarget {
  pool: Pool;
  /** Unset when the caller named no database: the tab stays where it is. */
  database?: string;
  /** Empty when the caller named no schema: the tab keeps the one it is in. */
  schemaName: string;
  /** Moves a connection to `schemaName`. */
  searchPathSql: string;
}

export interface TabStatement {
  sql: string;
  /** Whether the statement runs under a `statement_timeout` that the pool must not see. */
  hasTimeout: boolean;
}

interface Session {
  client: PoolClient;
  pool: Pool;
  /** The schema the connection is in; undefined when the end of a transaction may have undone the move there. */
  schemaName: string | undefined;
  hasMovedInTransaction: boolean;
  hasState: boolean;
  isLost: boolean;
  isReleased: boolean;
  onLost: () => void;
}

interface Tab {
  /** Settles when the statements before are done: a tab runs one at a time. */
  turn: Promise<void>;
  /** Statements that run or wait for their turn. */
  users: number;
  isClosed: boolean;
  /** The connection the tab keeps. */
  session?: Session;
}

/** The connection of one statement. `finish` must be called once, whatever became of the statement. */
export interface SessionLease {
  client: PoolClient;
  /** The tab already kept this connection: its settings are the tab's own. */
  isHeld: boolean;
  /** Returns whether a transaction is open now. */
  finish(): Promise<boolean>;
}

export function isInTransaction(client: PoolClient): boolean {
  const status = client.getTransactionStatus();
  return status === 'T' || status === 'E';
}

/** Whether the open transaction of `client` failed, so that the server only accepts its end. */
export function isTransactionAborted(client: PoolClient): boolean {
  return client.getTransactionStatus() === 'E';
}

/**
 * Waits until the transaction status is the current one; false when the connection is gone. A statement that fails is
 * reported before the server says in which state it left the transaction.
 */
async function awaitStatus(client: PoolClient): Promise<boolean> {
  if (client.readyForQuery !== false) return true;
  return client.query('').then(
    () => true,
    () => false
  );
}

/** Ends whatever a statement left on `client` and gives it back to its pool. */
export async function returnToPool(
  client: PoolClient,
  hasTimeout: boolean,
  isLost = false
): Promise<void> {
  if (isLost || !(await awaitStatus(client))) return client.release(true);
  let broken: Error | undefined;
  const cleanup = [
    ...(isInTransaction(client) ? ['ROLLBACK'] : []),
    ...(hasTimeout ? ['RESET statement_timeout'] : [])
  ];
  for (const statement of cleanup) {
    await client.query(statement).catch((err: Error) => {
      broken = err;
    });
  }
  // A client that could not be reset is dropped rather than pooled as it is.
  client.release(broken);
}

function closedTabError(): Error {
  return new Error('The statement did not run: its tab or its connection was closed.');
}

export class TabSessions {
  private readonly tabs = new Map<string, Tab>();

  async lease(
    tabId: string,
    target: SessionTarget,
    statement: TabStatement
  ): Promise<SessionLease> {
    const tab = this.tabs.get(tabId) ?? {
      turn: Promise.resolve(),
      users: 0,
      isClosed: false
    };
    this.tabs.set(tabId, tab);
    const endTurn = await this.takeTurn(tabId, tab);
    try {
      this.leaveUnusable(tab, target);
      const isHeld = tab.session !== undefined;
      const session = tab.session ?? (await this.connect(tab, target));
      if (isHeld) await this.moveToSchema(session, target);
      return {
        client: session.client,
        isHeld,
        finish: async () => {
          try {
            // A failed script may have run its first statements, so its text counts too.
            if (leavesSessionState(statement.sql)) session.hasState = true;
            return await this.settle(tab, session, statement.hasTimeout);
          } finally {
            endTurn();
          }
        }
      };
    } catch (err) {
      endTurn();
      throw err;
    }
  }

  /** Ends the transaction of a tab that is about to close. Throws when it could not be committed. */
  async resolve(tabId: string, shouldCommit: boolean, hasTimeout: boolean): Promise<void> {
    const tab = this.tabs.get(tabId);
    const endTurn = tab && (await this.takeTurn(tabId, tab));
    try {
      const session = tab?.session;
      if (!tab || !session || !isInTransaction(session.client)) {
        if (shouldCommit)
          throw new Error('Nothing was committed: the transaction had ended already.');
        return;
      }
      if (session.isLost || (shouldCommit && isTransactionAborted(session.client))) {
        this.discard(tab, session);
        if (!shouldCommit) return;
        throw new Error(
          'The transaction could not be committed: it had failed and was rolled back.'
        );
      }
      try {
        await session.client.query(shouldCommit ? 'COMMIT' : 'ROLLBACK');
      } finally {
        await this.settle(tab, session, hasTimeout);
      }
    } finally {
      endTurn?.();
    }
  }

  /** The tab is gone: what it kept is closed, which rolls back what it had not committed, and nothing is kept for it any more. */
  close(tabId: string): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    tab.isClosed = true;
    this.tabs.delete(tabId);
    if (tab.session) this.discard(tab, tab.session);
  }

  closeAll(): void {
    for (const tabId of [...this.tabs.keys()]) this.close(tabId);
  }

  /** Closes the connections that idle tabs keep in `pool`; false, and nothing closed, when a tab has a transaction there. */
  endIdleIn(pool: Pool): boolean {
    const inPool = [...this.tabs.values()].flatMap(tab =>
      tab.session?.pool === pool ? [{ tab, session: tab.session }] : []
    );
    if (inPool.some(({ session }) => !session.isLost && isInTransaction(session.client))) {
      return false;
    }
    for (const { tab, session } of inPool) if (tab.users === 0) this.discard(tab, session);
    return true;
  }

  private async takeTurn(tabId: string, tab: Tab): Promise<() => void> {
    const before = tab.turn;
    const { promise, resolve: endTurn } = Promise.withResolvers<void>();
    tab.turn = promise;
    tab.users += 1;
    await before;
    return () => {
      tab.users -= 1;
      const isUnused = tab.users === 0 && !tab.session;
      if (isUnused && this.tabs.get(tabId) === tab) this.tabs.delete(tabId);
      endTurn();
    };
  }

  /** Lets go of a connection the next statement cannot run on, and throws when the user has to know. */
  private leaveUnusable(tab: Tab, target: SessionTarget): void {
    if (tab.isClosed) throw closedTabError();
    const { session } = tab;
    if (!session) return;
    const isOpen = isInTransaction(session.client);
    if (session.isLost) {
      this.discard(tab, session);
      throw new Error(
        isOpen
          ? 'The connection of this tab was closed, and its open transaction was rolled back. Run its statements again.'
          : 'The connection of this tab was closed, and what SET and temporary tables left on it is gone. Run those statements again.'
      );
    }
    if (!target.database || session.pool === target.pool) return;
    if (isOpen) {
      throw new Error(
        'This tab has an open transaction in another database. Commit it or roll it back first.'
      );
    }
    this.discard(tab, session);
  }

  private async connect(tab: Tab, { pool, schemaName }: SessionTarget): Promise<Session> {
    const client = await pool.connect();
    if (tab.isClosed) {
      client.release();
      throw closedTabError();
    }
    const session: Session = {
      client,
      pool,
      schemaName,
      hasMovedInTransaction: false,
      hasState: false,
      isLost: false,
      isReleased: false,
      onLost: () => {
        session.isLost = true;
      }
    };
    // The pool listens to the clients it holds only; without a listener a lost connection ends the worker.
    client.on('error', session.onLost);
    client.on('end', session.onLost);
    return session;
  }

  private async moveToSchema(
    session: Session,
    { schemaName, searchPathSql }: SessionTarget
  ): Promise<void> {
    if (schemaName === '' || schemaName === session.schemaName) return;
    // A failed transaction accepts nothing but its end; the statement after that moves.
    if (isTransactionAborted(session.client)) return;
    const isInside = isInTransaction(session.client);
    try {
      await session.client.query(searchPathSql);
    } catch (err) {
      await awaitStatus(session.client);
      throw err;
    }
    session.schemaName = schemaName;
    session.hasMovedInTransaction ||= isInside;
  }

  /** After a statement: keeps the connection for its tab, or gives it back. Returns whether a transaction is open. */
  private async settle(tab: Tab, session: Session, hasTimeout: boolean): Promise<boolean> {
    // The tab may be closed while its statement runs, and while this waits.
    if (session.isReleased) return false;
    if (!session.isLost && !(await awaitStatus(session.client))) session.isLost = true;
    if (session.isReleased) return false;
    const isOpen = isInTransaction(session.client);
    if (!isOpen && session.hasMovedInTransaction) {
      session.schemaName = undefined;
      session.hasMovedInTransaction = false;
    }
    if (isOpen || session.hasState) {
      // A lost connection stays too, so that the next statement can say what is gone.
      if (tab.isClosed) this.discard(tab, session);
      else this.keep(tab, session);
      return isOpen && !session.isLost && !tab.isClosed;
    }
    this.letGo(tab, session);
    await bestEffort(
      returnToPool(session.client, hasTimeout, session.isLost),
      'give a tab connection back',
      log
    );
    this.stopListening(session);
    return false;
  }

  private keep(tab: Tab, session: Session): void {
    if (tab.session === session) return;
    tab.session = session;
    const { pool } = session;
    // A kept connection must not use up the places of everything else.
    pool.options.max += 1;
    // The pool looks at who waits for a place only when a client comes back.
    if (pool.waitingCount > 0) {
      void bestEffort(
        pool.connect().then(client => client.release()),
        'wake a statement that waits for a connection',
        log
      );
    }
  }

  private letGo(tab: Tab, session: Session): void {
    session.isReleased = true;
    if (tab.session !== session) return;
    tab.session = undefined;
    session.pool.options.max -= 1;
  }

  private discard(tab: Tab, session: Session): void {
    this.letGo(tab, session);
    session.client.release(true);
    this.stopListening(session);
  }

  private stopListening({ client, onLost }: Session): void {
    client.removeListener('error', onLost);
    client.removeListener('end', onLost);
  }
}
