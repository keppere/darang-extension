import type { DuckDBConnection } from '@duckdb/node-api';
import { ConnectionLock } from './connectionLock';

/** Where a connection stands, so that a run names its database only when that changed. */
export interface ConnectionPlace {
  /** The `database` of the last run. */
  request?: string;
  /** The catalog the connection is in: a `USE` typed by the user moves it. */
  catalog?: string;
}

/** A connection that lasts, with the lock that keeps it to one statement at a time. */
export interface Lane {
  conn: DuckDBConnection;
  lock: ConnectionLock;
  place: ConnectionPlace;
}

export interface TabSession extends Lane {
  hasTransaction: boolean;
  isClosed: boolean;
}

/** Words that may begin or end a transaction. */
const TRANSACTION_WORD = /\b(?:begin|start|commit|end|rollback|abort)\b/i;

/** The database counts transactions: two statements have the same number only inside one. */
async function isInTransaction(conn: DuckDBConnection): Promise<boolean> {
  const id = async () =>
    String((await conn.runAndReadAll('SELECT txid_current()')).getRowsJson()[0]);
  try {
    return (await id()) === (await id());
  } catch {
    // An aborted transaction refuses everything but ROLLBACK.
    return true;
  }
}

/**
 * The connections of the query tabs. Each tab has its own from its first run until it closes, so that its transaction,
 * settings, `USE` and temporary tables are its own. Grid saves, the tree and the editors use the shared one.
 */
export class TabSessions {
  private readonly tabs = new Map<string, Promise<TabSession>>();
  private readonly closing = new Set<Promise<void>>();

  constructor(private readonly connect: () => Promise<DuckDBConnection>) {}

  get(key: string): Promise<TabSession> {
    const open = this.tabs.get(key);
    if (open) return open;
    const opening = this.connect().then(conn => ({
      conn,
      lock: new ConnectionLock(),
      place: {},
      hasTransaction: false,
      isClosed: false
    }));
    this.tabs.set(key, opening);
    opening.catch(() => this.tabs.delete(key));
    return opening;
  }

  /** After a run of the tab: whether it has a transaction. */
  async settle(tab: TabSession, sql: string): Promise<boolean> {
    if (tab.hasTransaction || TRANSACTION_WORD.test(sql)) {
      tab.hasTransaction = await isInTransaction(tab.conn);
    }
    return tab.hasTransaction;
  }

  /** Commits or rolls back what the tab has open. */
  async resolve(key: string, commit: boolean): Promise<void> {
    const tab = await this.tabs.get(key);
    if (!tab) return;
    const release = await tab.lock.acquire();
    try {
      if (tab.hasTransaction && !tab.isClosed) await tab.conn.run(commit ? 'COMMIT' : 'ROLLBACK');
    } finally {
      if (!tab.isClosed) await this.settle(tab, '');
      release();
    }
  }

  /** The tab closed: its query stops, and what it left open is rolled back. */
  async release(key: string): Promise<void> {
    const opening = this.tabs.get(key);
    if (!opening) return;
    this.tabs.delete(key);
    const closed = this.close(opening);
    this.closing.add(closed);
    try {
      await closed;
    } finally {
      this.closing.delete(closed);
    }
  }

  private async close(opening: Promise<TabSession>): Promise<void> {
    const tab = await opening;
    // A run that waits for its turn must not start on the closed connection.
    tab.isClosed = true;
    tab.conn.interrupt();
    const release = await tab.lock.acquire();
    try {
      tab.conn.closeSync();
    } finally {
      release();
    }
  }

  /** The connection closed. */
  async clear(): Promise<void> {
    const open = [...this.tabs.keys()].map(key => this.release(key));
    await Promise.allSettled([...open, ...this.closing]);
  }
}
