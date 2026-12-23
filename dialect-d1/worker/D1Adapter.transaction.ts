// ──────────────────────────────────────────────
// D1Adapter — Transactions.
//
// D1's HTTP query endpoint is stateless per request: there's no session to hold a `BEGIN` open
// across separate calls the way a native pg/mysql/sqlite connection can. Instead:
//   - beginTransaction() starts client-side buffering — no network call yet.
//   - insertRow/updateRow/deleteRow (see D1Adapter.dml.ts) and non-background writing statements
//     sent through query() (see D1Adapter.query.ts) push onto that buffer instead of executing
//     immediately while a transaction is open.
//   - commit() wraps the buffered statements in a literal `BEGIN TRANSACTION; ...; COMMIT;`
//     script and sends it as ONE HTTP request — real SQLite-engine atomicity, since it's one
//     underlying connection for that single call. Parameter values are inlined as SQL literals
//     via escapeSqlLiteral() below, since the query endpoint's `params` array doesn't support
//     per-statement binding across a concatenated multi-statement script.
//   - rollback() discards the buffer — zero HTTP calls, trivially correct (nothing was sent).
//
// Scope: reads and background/read-only runs through query() still execute immediately against
// D1 and see committed data only. There is deliberately no support for reading your own
// uncommitted writes mid-transaction — nothing has been sent to D1 yet to read back.
// ──────────────────────────────────────────────

import { tokenize } from '@host/shared/sql';
import type { D1Adapter } from './D1Adapter';

export interface D1AdapterTransactionMixin {
  beginTransaction(database?: string): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
}

/** Safely inlines a bound value as a SQLite literal for the commit()-time combined script. */
export function escapeSqlLiteral(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';

  if (typeof value === 'string') {
    return `'${value.replace(/'/g, "''")}'`;
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`Cannot inline non-finite number ${value} into a D1 transaction script.`);
    }
    return String(value);
  }

  if (typeof value === 'boolean') {
    return value ? '1' : '0';
  }

  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    return `X'${Buffer.from(value).toString('hex')}'`;
  }

  throw new Error(
    `Cannot inline a value of type "${typeof value}" into a D1 transaction script. ` +
      `Only strings, numbers, booleans, null, and binary blobs are supported.`
  );
}

/**
 * Substitutes `?` (and `?N`) parameter tokens in `sql` with escaped literals from `params`.
 * Tokenizing keeps `?` inside string literals, comments, or quoted identifiers intact.
 */
function inlineParams(sql: string, params: unknown[]): string {
  const tokens = tokenize(sql, 'd1');
  let nextIndex = 0;
  let out = '';

  for (const token of tokens) {
    if (token.type === 'parameter' && token.value.startsWith('?')) {
      let idx: number;
      if (token.value === '?') {
        idx = nextIndex++;
      } else {
        const numbered = Number(token.value.slice(1));
        idx = numbered - 1;
        nextIndex = numbered;
      }
      if (idx < 0 || idx >= params.length) {
        throw new Error(`D1 transaction script has more "?" placeholders than bound params.`);
      }
      out += escapeSqlLiteral(params[idx]);
      continue;
    }
    out += token.value;
  }

  // A trailing `--` comment without a newline would swallow the `;` separator `commit()` appends.
  const last = tokens[tokens.length - 1];
  if (last?.type === 'comment' && last.value.startsWith('--') && !last.value.endsWith('\n')) {
    out += '\n';
  }

  return out;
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

    const statements = buffer.map(({ sql, params }) => inlineParams(sql, params));
    await this.execute(database, ['BEGIN TRANSACTION', ...statements, 'COMMIT'].join(';\n'));
  },

  async rollback(this: D1Adapter): Promise<void> {
    this.inTransaction = false;
    this.txBuffer = [];
    this.txDatabase = undefined;
    this.txKey = undefined;
  }
};
