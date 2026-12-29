import type Database from 'better-sqlite3';
import { bestEffortSync } from '@shared/utils/async';
import { log as rootLog } from '@host/worker/log';

const log = rootLog.child('sqlite-handles');

interface HandleState {
  runs: number;
  isClosing: boolean;
  isInterrupted: boolean;
  /** Its own `busy_timeout`, while the wait is off. */
  heldTimeout?: number;
}

/** Runs a PRAGMA that does not touch the rows being read, during which the driver would refuse it. */
export function pragmaWhileReading(db: Database.Database, pragma: string, simple = true): unknown {
  db.unsafeMode(true);
  try {
    return db.pragma(pragma, { simple });
  } finally {
    db.unsafeMode(false);
  }
}

/** The databases of a handle, in its order. A query on `pragma_database_list` would lock the file in a transaction. */
export const databaseList = (db: Database.Database) =>
  pragmaWhileReading(db, 'database_list', false) as { name: string; file: string }[];

/**
 * Every open handle of a connection. A handle leaves only when it is closed, which it cannot be while its rows are read, so
 * the last run on it does that. All handles are on one thread: a wait for a lock that another of them holds in a transaction
 * would keep that one from ever ending it, so the wait is off as long as there is one. A handle whose rows are read has a lock too.
 */
export class Handles {
  private readonly states = new Map<Database.Database, HandleState>();

  add(db: Database.Database): Database.Database {
    this.states.set(db, { runs: 0, isClosing: false, isInterrupted: false });
    return db;
  }

  /** Marks a run on `db`. Call what it returns once, when the run has ended. */
  use(db: Database.Database): () => void {
    const state = this.states.get(db);
    if (!state) return () => undefined;
    state.runs++;
    return () => {
      state.runs--;
      this.closeUnused(db, state);
    };
  }

  isInUse(db: Database.Database): boolean {
    return (this.states.get(db)?.runs ?? 0) > 0;
  }

  /** Whether something runs on any handle but `db`. */
  isAnotherInUse(db?: Database.Database): boolean {
    return [...this.states.keys()].some(other => other !== db && this.isInUse(other));
  }

  /** Closes `db` as soon as nothing runs on it, which rolls back. `interrupts`: its runs are to stop. */
  close(db: Database.Database, interrupts = false): void {
    const state = this.states.get(db);
    if (!state) return;
    state.isClosing = true;
    state.isInterrupted ||= interrupts;
    this.closeUnused(db, state);
  }

  closeAll(): void {
    for (const db of [...this.states.keys()]) this.close(db, true);
  }

  isInterrupted(db: Database.Database): boolean {
    return this.states.get(db)?.isInterrupted ?? false;
  }

  /**
   * Turns the wait of `db` off or back on. For right before each use, since any handle can begin or end a transaction.
   * `asSet`: back on in any case, for a statement that reads or sets it.
   */
  settleWait(db: Database.Database, asSet = false): void {
    const state = this.states.get(db);
    if (!state) return;
    const mustNotWait =
      !asSet &&
      [...this.states.keys()].some(
        other => other !== db && (other.inTransaction || this.isInUse(other))
      );
    if (!mustNotWait && state.heldTimeout === undefined) return;
    const timeout = Number(pragmaWhileReading(db, 'busy_timeout'));
    if (mustNotWait) {
      if (timeout === 0) return;
      state.heldTimeout = timeout;
      pragmaWhileReading(db, 'busy_timeout = 0');
    } else {
      // Any other value was set by the user meanwhile.
      if (timeout === 0) pragmaWhileReading(db, `busy_timeout = ${state.heldTimeout ?? 0}`);
      state.heldTimeout = undefined;
    }
  }

  private closeUnused(db: Database.Database, state: HandleState): void {
    if (!state.isClosing || state.runs > 0) return;
    this.states.delete(db);
    bestEffortSync(() => db.close(), 'close a SQLite handle', log);
  }
}
