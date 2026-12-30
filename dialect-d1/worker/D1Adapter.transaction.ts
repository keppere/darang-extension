// ──────────────────────────────────────────────
// D1Adapter — Transactions.
//
// D1's HTTP query endpoint is stateless per request: there's no session to hold a `BEGIN` open
// across separate calls the way a native pg/mysql/sqlite connection can. Instead:
//   - beginTransaction() starts client-side buffering — no network call yet.
//   - insertRow/updateRow/deleteRow (see D1Adapter.dml.ts) and non-background writing statements
//     sent through query() (see D1Adapter.query.ts) push onto that buffer instead of executing
//     immediately while a transaction is open.
//   - commit() sends the buffered statements, each with its own values, as ONE `batch` request, which D1 saves whole or
//     not at all. `BEGIN TRANSACTION` itself is refused by D1.
//   - rollback() discards the buffer — zero HTTP calls, trivially correct (nothing was sent).
//
// Scope: reads and background/read-only runs through query() still execute immediately against
// D1 and see committed data only. There is deliberately no support for reading your own
// uncommitted writes mid-transaction — nothing has been sent to D1 yet to read back.
// ──────────────────────────────────────────────

import type { D1Adapter } from './D1Adapter';
import { withGuardMessage } from './changeGuard';

export interface D1AdapterTransactionMixin {
  beginTransaction(database?: string): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
}

export const d1AdapterTransactionMixin: D1AdapterTransactionMixin = {
  async beginTransaction(this: D1Adapter, database?: string): Promise<void> {
    this.inTransaction = true;
    this.txBuffer = [];
    this.txDatabase = undefined;
    this.txKey = undefined;
    this.bindTransaction(database);
  },

  async commit(this: D1Adapter): Promise<void> {
    const buffer = this.txBuffer;
    const database = this.txDatabase;
    this.inTransaction = false;
    this.txBuffer = [];
    this.txDatabase = undefined;
    this.txKey = undefined;

    if (buffer.length === 0) return;

    await this.executeAtomically(database, buffer).catch((err: unknown) => {
      throw withGuardMessage(err);
    });
  },

  async rollback(this: D1Adapter): Promise<void> {
    this.inTransaction = false;
    this.txBuffer = [];
    this.txDatabase = undefined;
    this.txKey = undefined;
  }
};
