import type Database from 'better-sqlite3';
import { bestEffortSync } from '@shared/utils/async';
import { errorCode } from '@shared/utils/errors';
import { log as rootLog } from '@host/worker/log';
import { stateLeftBy } from './tabStatement';

const log = rootLog.child('sqlite-tabs');

interface AttachedFile {
  name: string;
  file: string;
}

/** The connection the tabs belong to. */
export interface TabSessionHost {
  /** The handle everything runs on that has no state of its own. */
  shared(): Database.Database;
  /** A second handle to the same file. Undefined when the database is only in the shared one. */
  openSecond(): Database.Database | undefined;
  busyTimeout(): number;
  /** The shared handle got other attached files. */
  onAttachedChange(): void;
}

interface TabSession {
  db: Database.Database;
  /** It has a setting or a temporary object, so it stays open without a transaction. */
  isLasting: boolean;
  runs: number;
  isReleased: boolean;
}

export interface TabRun {
  db: Database.Database;
  /** Throws once the tab is closed. */
  throwIfReleased(): void;
  /** Puts the handle away when the tab has nothing on it. Returns whether the tab has a transaction. */
  finish(): boolean;
}

function attachedFiles(db: Database.Database): AttachedFile[] {
  return (db.pragma('database_list') as AttachedFile[]).filter(
    ({ name, file }) => name !== 'main' && name !== 'temp' && file !== ''
  );
}

/** Does to `db` what turns the attached files `before` into `after`. Returns whether that was anything. */
function applyAttached(
  db: Database.Database,
  before: AttachedFile[],
  after: AttachedFile[]
): boolean {
  const isIn = (list: AttachedFile[], entry: AttachedFile) =>
    list.some(other => other.name === entry.name && other.file === entry.file);
  const extra = before.filter(entry => !isIn(after, entry));
  const missing = after.filter(entry => !isIn(before, entry));
  const quoted = (name: string) => `"${name.replace(/"/g, '""')}"`;
  for (const { name } of extra) db.prepare(`DETACH DATABASE ${quoted(name)}`).run();
  for (const { name, file } of missing) {
    db.prepare(`ATTACH DATABASE ? AS ${quoted(name)}`).run(file);
  }
  return extra.length + missing.length > 0;
}

/**
 * The handles of the query tabs. A tab runs on the shared handle until it starts a transaction or changes something of
 * its connection; then it has a handle of its own, so nobody else is in its transaction.
 */
export class TabSessions {
  private readonly sessions = new Map<string, TabSession>();
  /** The tab whose transaction is on the shared handle, for a database that has no second one. */
  private sharedOwner: string | undefined;

  constructor(private readonly host: TabSessionHost) {}

  get size(): number {
    return this.sessions.size;
  }

  /** Whether a tab has a transaction, on any handle but `except`. */
  hasTransaction(except?: Database.Database): boolean {
    if (this.sharedOwner !== undefined && this.host.shared().inTransaction) return true;
    return [...this.sessions.values()].some(({ db }) => db !== except && db.inTransaction);
  }

  /**
   * The error to show for `err`: "database is locked" gets the reason when a tab has it, since waiting does not help.
   */
  explain(err: unknown, running?: Database.Database): unknown {
    if (!errorCode(err)?.startsWith('SQLITE_BUSY') || !this.hasTransaction(running)) return err;
    return Object.assign(
      new Error(
        'The database is locked: a query tab of this connection has an open transaction. Commit it or roll it back there, then try again.',
        { cause: err }
      ),
      { code: errorCode(err) }
    );
  }

  /** Throws when a tab has a transaction on the shared handle, which a save would become part of. */
  requireSharedFree(): void {
    if (this.sharedOwner === undefined || !this.host.shared().inTransaction) return;
    throw new Error(
      'A query tab of this connection has an open transaction, and a database in memory has only one. Commit it or roll it back there, then try again.'
    );
  }

  /** The handle for one run of a tab. */
  start(key: string, statements: string[]): TabRun {
    const shared = this.host.shared();
    const states = statements.map(stateLeftBy);
    // While the shared handle is in a transaction it is that of a grid save, which a run must not become part of.
    const needsOwn =
      states.some(state => state !== undefined) || (shared.inTransaction && !this.sharedOwner);
    let session = this.sessions.get(key);
    if (!session && needsOwn) {
      const db = this.host.openSecond();
      if (db) {
        session = { db, isLasting: false, runs: 0, isReleased: false };
        this.sessions.set(key, session);
      }
    }
    if (!session) return this.startOnShared(key, shared, states.includes('transaction'));

    const own = session;
    if (states.includes('lasting')) own.isLasting = true;
    bestEffortSync(
      () => applyAttached(own.db, attachedFiles(own.db), attachedFiles(shared)),
      'share the attached files',
      log
    );
    const attachedBefore = attachedFiles(own.db);
    own.runs++;
    // All handles are on this thread: a wait for a lock of another tab would keep that tab from ever ending it.
    const timeout = own.db.pragma('busy_timeout', { simple: true });
    const mustNotWait = shared.inTransaction || this.hasTransaction(own.db);
    if (mustNotWait) own.db.pragma('busy_timeout = 0');
    return {
      db: own.db,
      throwIfReleased: () => {
        if (own.isReleased) throw new Error('Query execution was interrupted: its tab was closed.');
      },
      finish: () => {
        own.runs--;
        if (own.db.open && mustNotWait) own.db.pragma(`busy_timeout = ${String(timeout)}`);
        if (own.db.open) this.shareAttached(attachedBefore, attachedFiles(own.db));
        const hasTransaction = !own.isReleased && own.db.inTransaction;
        if (own.isReleased || (!hasTransaction && !own.isLasting)) this.close(key, own);
        this.updateSharedTimeout();
        return hasTransaction;
      }
    };
  }

  private startOnShared(key: string, db: Database.Database, begins: boolean): TabRun {
    const wasInTransaction = db.inTransaction;
    return {
      db,
      throwIfReleased: () => undefined,
      finish: () => {
        if (!db.open || !db.inTransaction) this.sharedOwner = undefined;
        else if (begins && !wasInTransaction) this.sharedOwner = key;
        return this.sharedOwner === key;
      }
    };
  }

  /** An `ATTACH` or `DETACH` typed in a tab is for the whole connection. */
  private shareAttached(before: AttachedFile[], after: AttachedFile[]): void {
    bestEffortSync(
      () => {
        if (applyAttached(this.host.shared(), before, after)) this.host.onAttachedChange();
      },
      'share the attached files of a tab',
      log
    );
  }

  private updateSharedTimeout(): void {
    const timeout = this.hasTransaction() ? 0 : this.host.busyTimeout();
    this.host.shared().pragma(`busy_timeout = ${timeout}`);
  }

  private close(key: string, session: TabSession): void {
    if (this.sessions.get(key) === session) this.sessions.delete(key);
    // A handle whose rows are being read cannot close: the run that reads them does it.
    if (session.runs > 0) return;
    // Closing rolls back.
    bestEffortSync(() => session.db.close(), 'close the handle of a tab', log);
  }

  /** Commits or rolls back what the tab has open. */
  resolve(key: string, commit: boolean): void {
    const db =
      this.sessions.get(key)?.db ?? (this.sharedOwner === key ? this.host.shared() : undefined);
    if (db?.inTransaction) db.prepare(commit ? 'COMMIT' : 'ROLLBACK').run();
    if (this.sharedOwner === key) this.sharedOwner = undefined;
    else if (db) this.updateSharedTimeout();
  }

  /** The tab closed: what it left open is rolled back. */
  release(key: string): void {
    const session = this.sessions.get(key);
    if (session) {
      session.isReleased = true;
      this.close(key, session);
      this.updateSharedTimeout();
    } else if (this.sharedOwner === key) {
      this.resolve(key, false);
    }
  }

  /** The connection closes. */
  closeAll(): void {
    this.sharedOwner = undefined;
    for (const [key, session] of [...this.sessions]) {
      session.isReleased = true;
      this.close(key, session);
    }
  }
}
