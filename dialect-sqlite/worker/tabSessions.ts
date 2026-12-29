import type Database from 'better-sqlite3';
import { bestEffortSync } from '@shared/utils/async';
import { errorCode } from '@shared/utils/errors';
import { log as rootLog } from '@host/worker/log';
import { databaseList, pragmaWhileReading, type Handles } from './handles';
import { journalSchema, stateLeftBy } from './tabStatement';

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
  /** The shared handle got other attached files. */
  onAttachedChange(): void;
}

interface TabSession {
  db: Database.Database;
  /** It has a setting or a temporary object, so it stays open without a transaction. */
  isLasting: boolean;
}

/** A run of a tab on the shared handle. */
interface SharedRun {
  key: string;
  isReleased: boolean;
}

export interface TabRun {
  db: Database.Database;
  /** Whether the tab closed since. */
  isReleased(): boolean;
  /** Puts the handle away when the tab has nothing on it. Returns whether the tab has a transaction. */
  finish(): boolean;
}

function attachedFiles(db: Database.Database): AttachedFile[] {
  return databaseList(db).filter(
    ({ name, file }) => name !== 'main' && name !== 'temp' && file !== ''
  );
}

const isIn = (list: AttachedFile[], entry: AttachedFile) =>
  list.some(other => other.name === entry.name && other.file === entry.file);

/** Does to `db` what turns the attached files `before` into `after`. Returns whether that was anything. */
function applyAttached(
  db: Database.Database,
  before: AttachedFile[],
  after: AttachedFile[]
): boolean {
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
  private readonly sharedRuns = new Set<SharedRun>();
  /** The tab that began the transaction on the shared handle, for a database that has no second one. */
  private sharedOwner: string | undefined;

  constructor(
    private readonly host: TabSessionHost,
    private readonly handles: Handles
  ) {}

  get size(): number {
    return this.sessions.size;
  }

  private ownsShared(key: string): boolean {
    return this.sharedOwner === key && this.host.shared().inTransaction;
  }

  /** Whether a tab has a transaction, on any handle but `except`. */
  private hasTransaction(except?: Database.Database): boolean {
    if (this.isSharedOwned()) return true;
    return [...this.sessions.values()].some(({ db }) => db !== except && db.inTransaction);
  }

  /**
   * The error to show for `err`: "database is locked" gets the reason when a tab has it, since waiting does not help.
   */
  explain(err: unknown, running?: Database.Database): unknown {
    if (!errorCode(err)?.startsWith('SQLITE_BUSY')) return err;
    let reason: string;
    if (this.hasTransaction(running)) {
      reason =
        'a query tab of this connection has an open transaction. Commit it or roll it back there, then try again.';
    } else if (this.handles.isAnotherInUse(running)) {
      reason =
        'another query of this connection is still reading its rows. Try again when it has ended.';
    } else return err;
    return Object.assign(new Error(`The database is locked: ${reason}`, { cause: err }), {
      code: errorCode(err)
    });
  }

  /** Throws when a change on the shared handle would become part of a transaction that `key` (or no tab) did not begin. */
  requireSharedFree(key?: string): void {
    // An owner whose transaction ended owns nothing that begins after it.
    if (!this.host.shared().inTransaction) this.sharedOwner = undefined;
    else if (this.sharedOwner !== key) this.refuseShared();
  }

  private refuseShared(): never {
    throw new Error(
      this.sharedOwner === undefined
        ? 'Changes of this connection are being saved, and its database has only one transaction. Try again in a moment.'
        : 'A query tab of this connection has an open transaction, and a database in memory has only one. Commit it or roll it back there, then try again.'
    );
  }

  /** Whether the transaction on the shared handle is that of a tab. */
  isSharedOwned(): boolean {
    return this.sharedOwner !== undefined && this.ownsShared(this.sharedOwner);
  }

  /** Right before `statement` runs on the shared handle, for the tab `key` or for none. */
  enterShared(statement: Database.Statement, key?: string): void {
    if (statement.reader && statement.readonly) return;
    this.requireSharedFree(key);
    if (this.host.shared().inTransaction) return;
    if (stateLeftBy(statement.source) === 'transaction') this.sharedOwner = key;
  }

  /** The handle for one run of a tab. */
  start(key: string, statements: string[]): TabRun {
    const shared = this.host.shared();
    if (this.ownsShared(key)) return this.startOnShared(key, shared);
    const states = statements.map(stateLeftBy);
    // Leaving WAL changes the file, for which no other handle may have it open.
    const isLasting =
      states.includes('lasting') ||
      statements.some((sql, i) => states[i] === 'journal' && !this.isInWal(shared, sql));
    // While the shared handle is in a transaction, that is not of this tab.
    const needsOwn = isLasting || states.includes('transaction') || shared.inTransaction;
    let session = this.sessions.get(key);
    if (!session && needsOwn) {
      const db = this.host.openSecond();
      if (db) {
        session = { db, isLasting: false };
        this.sessions.set(key, session);
      }
    }
    if (!session) return this.startOnShared(key, shared);

    const own = session;
    if (isLasting) own.isLasting = true;
    this.handles.settleWait(own.db);
    this.followShared(own.db);
    const attachedBefore = attachedFiles(own.db);
    const isReleased = () => this.sessions.get(key) !== own;
    return {
      db: own.db,
      isReleased,
      finish: () => {
        if (isReleased()) return false;
        this.shareAttached(attachedBefore, attachedFiles(own.db));
        this.settle(key, own);
        return own.db.open && own.db.inTransaction;
      }
    };
  }

  /** Whether a file whose journal mode `statement` sets is in WAL mode. Without a schema it sets that of every file. */
  private isInWal(db: Database.Database, statement: string): boolean {
    const schema = journalSchema(statement);
    return databaseList(db).some(
      ({ name }) =>
        (schema === undefined || name.toLowerCase() === schema.toLowerCase()) &&
        pragmaWhileReading(db, `"${name.replace(/"/g, '""')}".journal_mode`) === 'wal'
    );
  }

  private startOnShared(key: string, db: Database.Database): TabRun {
    const run: SharedRun = { key, isReleased: false };
    this.sharedRuns.add(run);
    return {
      db,
      isReleased: () => run.isReleased,
      finish: () => {
        this.sharedRuns.delete(run);
        if (!db.open || this.handles.isInterrupted(db)) return false;
        if (run.isReleased) this.release(key);
        return this.ownsShared(key);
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

  private followShared(db: Database.Database): void {
    bestEffortSync(
      () => applyAttached(db, attachedFiles(db), attachedFiles(this.host.shared())),
      'share the attached files',
      log
    );
  }

  /** The tabs that do nothing now get the attached files of the shared handle; the others do when they run again. */
  updateAttached(): void {
    for (const { db } of this.sessions.values()) {
      if (db.inTransaction || this.handles.isInUse(db)) continue;
      this.handles.settleWait(db);
      this.followShared(db);
    }
  }

  /** Once nothing runs on the handle of a tab and it has no transaction: closes it, or brings one that stays up to date. */
  private settle(key: string, session: TabSession): void {
    const { db, isLasting } = session;
    if (db.inTransaction || this.handles.isInUse(db)) return;
    if (isLasting) {
      this.followShared(db);
      return;
    }
    this.sessions.delete(key);
    this.handles.close(db);
  }

  /** Commits or rolls back what the tab has open. */
  resolve(key: string, commit: boolean): void {
    const session = this.sessions.get(key);
    const db = session?.db ?? (this.ownsShared(key) ? this.host.shared() : undefined);
    if (!db?.inTransaction) return;
    this.handles.settleWait(db);
    try {
      db.prepare(commit ? 'COMMIT' : 'ROLLBACK').run();
    } catch (err) {
      throw this.explain(err, db);
    }
    if (session) this.settle(key, session);
  }

  /** The tab closed: what it left open is rolled back. */
  release(key: string): void {
    const session = this.sessions.get(key);
    if (session) {
      this.sessions.delete(key);
      this.handles.close(session.db, true);
    }
    const running = [...this.sharedRuns].filter(run => run.key === key);
    // Nothing can be rolled back while rows are read: the last run that reads them does it.
    if (running.length > 0) for (const run of running) run.isReleased = true;
    else if (this.sharedOwner === key) this.resolve(key, false);
  }

  /** The connection closed. */
  clear(): void {
    this.sharedOwner = undefined;
    this.sharedRuns.clear();
    this.sessions.clear();
  }
}
