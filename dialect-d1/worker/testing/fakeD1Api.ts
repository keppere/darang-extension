// The D1 API on a real SQLite in memory, with the answers and the limits the live one gave: values go through JSON as doubles,
// a BLOB is a list of numbers, infinity is null, a number binds as a REAL, one request is atomic, and `BEGIN` is refused.

import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { errorMessage } from '@shared/utils/errors';

export const FAKE_CONFIG: ConnectionConfig = {
  id: 'c',
  name: 'Fake D1',
  dialect: 'd1',
  host: '',
  port: 0,
  user: '',
  accountId: '0123456789abcdef0123456789abcdef',
  databaseId: '11111111-2222-3333-4444-555555555555',
  apiToken: 'token'
};

interface Statement {
  sql: string;
  params?: unknown[];
}

const TRANSACTION_REFUSAL =
  'To execute a transaction, please use the state.storage.transaction() or state.storage.transactionSync() APIs instead of the SQL BEGIN TRANSACTION or SAVEPOINT statements.';

const reply = (body: object, status = 200): Response =>
  ({ ok: status < 400, status, json: async () => body }) as Response;

const refusal = (message: string, code = 7500) =>
  reply({ success: false, result: [], errors: [{ code, message }], messages: [] }, 400);

function bindable(value: unknown): SQLInputValue {
  if (Array.isArray(value)) return Uint8Array.from(value as number[]);
  if (typeof value === 'boolean' || (typeof value === 'object' && value !== null)) {
    return String(value);
  }
  return value as SQLInputValue;
}

function jsonOf(value: unknown): unknown {
  if (typeof value === 'bigint') return Number(value);
  if (value instanceof Uint8Array) return Array.from(value);
  return typeof value === 'number' && !Number.isFinite(value) ? null : value;
}

export class FakeD1Api {
  readonly db: DatabaseSync;
  /** The statements of each request to the database, as they were sent. */
  readonly requests: Statement[][] = [];

  constructor() {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    this.db = new DatabaseSync(':memory:');
  }

  /** Runs `sql` beside the API, for the start of a test. */
  exec(sql: string): void {
    this.db.exec(sql);
  }

  /** The rows as SQLite has them, integers exact. */
  rows(sql: string): Record<string, unknown>[] {
    const statement = this.db.prepare(sql);
    statement.setReadBigInts(true);
    return statement.all().map(row => ({ ...row }));
  }

  readonly fetch = async (url: string, init: { method: string; body?: string }) => {
    if (init.method === 'GET') {
      return reply({ success: true, result: { name: 'my-db' }, errors: [], messages: [] });
    }
    const body = JSON.parse(init.body ?? '{}') as Statement & { batch?: Statement[] };
    const statements = body.batch ?? [body];
    this.requests.push(statements);
    return this.answer(statements, url.endsWith('/raw'));
  };

  private answer(statements: Statement[], isRaw: boolean): Response {
    for (const { sql, params = [] } of statements) {
      if (/^\s*(?:BEGIN|SAVEPOINT|COMMIT|ROLLBACK)\b/i.test(sql))
        return refusal(TRANSACTION_REFUSAL);
      if (Buffer.byteLength(sql) > 100_000) {
        return refusal('statement too long: SQLITE_TOOBIG');
      }
      if (params.length > 100) return refusal('too many SQL variables at offset 207: SQLITE_ERROR');
    }
    this.db.exec('BEGIN');
    try {
      const result = statements.map(statement => this.run(statement, isRaw));
      this.db.exec('COMMIT');
      return reply({ success: true, result, errors: [], messages: [] });
    } catch (err) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      return refusal(`${errorMessage(err)}: SQLITE_ERROR`);
    }
  }

  private run({ sql, params = [] }: Statement, isRaw: boolean) {
    const statement = this.db.prepare(sql);
    const values = params.map(bindable);
    const columns = statement.columns().map(column => column.name);
    if (columns.length > 100) throw new Error('too many columns in result set');
    const meta = { duration: 0, changes: 0, last_row_id: 0 };
    if (columns.length === 0) {
      const { changes, lastInsertRowid } = statement.run(...values);
      meta.changes = Number(changes);
      meta.last_row_id = Number(lastInsertRowid);
      return { success: true, results: isRaw ? { columns, rows: [] } : [], meta };
    }
    statement.setReadBigInts(true);
    statement.setReturnArrays(true);
    const rows = (statement.all(...values) as unknown as unknown[][]).map(row => row.map(jsonOf));
    const objects = () => rows.map(row => Object.fromEntries(columns.map((c, i) => [c, row[i]])));
    return { success: true, results: isRaw ? { columns, rows } : objects(), meta };
  }
}
