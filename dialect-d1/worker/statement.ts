// One statement as D1's API takes it, with its values.

import { tokenize } from '@host/shared/sql';

export interface D1Statement {
  sql: string;
  params?: unknown[];
}

/** The longest statement D1 runs, in bytes. Its values do not count. */
const MAX_STATEMENT_BYTES = 100_000;

const MAX_PARAMS = 100;

/**
 * The SQL of a value that the API would change: it binds every number as a REAL (7 becomes 7.0 in a column without a type), a
 * boolean as the text `true`, and has no JSON for infinity or an integer past 2^53. Null for a value that is sent as it is.
 */
function valueSql(value: unknown): string | null {
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (typeof value === 'bigint') return value < 0n ? `(${value})` : String(value);
  // Boxed: a REAL that has to stay one (`asReal`), which is what a parameter becomes.
  if (value instanceof Number && Number.isFinite(value.valueOf())) return null;
  if (value instanceof Number) return valueSql(value.valueOf());
  if (typeof value !== 'number') return null;
  if (value === Infinity) return '9e999';
  if (value === -Infinity) return '(-9e999)';
  if (Object.is(value, -0)) return '(-0.0)';
  if (!Number.isSafeInteger(value)) return null;
  return value < 0 ? `(${value})` : String(value);
}

/** The value in the JSON of a request. D1 binds a list of numbers as a BLOB. */
function jsonValue(value: unknown): unknown {
  if (value === undefined) return null;
  return value instanceof Uint8Array ? Array.from(value) : value;
}

/**
 * The statement with its values: `?` stays for text, bytes and REALs, and an integer is written into the text. Working on
 * tokens leaves a `?` in a string, a comment or a name alone.
 */
export function bindStatement(sql: string, values: readonly unknown[] = []): D1Statement {
  const tokens = tokenize(sql, 'd1');
  const placeholders = tokens.filter(t => t.type === 'parameter');
  if (placeholders.length === 0 && values.length === 0) return { sql };
  if (placeholders.some(t => !t.value.startsWith('?'))) {
    return {
      sql,
      params: values.map(v => (typeof v === 'boolean' ? Number(v) : jsonValue(v)))
    };
  }

  const params: unknown[] = [];
  let nextIndex = 0;
  let out = '';
  for (const token of tokens) {
    if (token.type !== 'parameter') {
      out += token.value;
      continue;
    }
    const index = token.value === '?' ? nextIndex : Number(token.value.slice(1)) - 1;
    nextIndex = index + 1;
    if (index < 0 || index >= values.length) {
      throw new Error(`The statement has more "?" placeholders than values (${values.length}).`);
    }
    const literal = valueSql(values[index]);
    if (literal === null) params.push(jsonValue(values[index]));
    // `LIMIT?` is a statement, and `LIMIT5` is not.
    const gap = literal !== null && /[\w$]$/.test(out) ? ' ' : '';
    out += gap + (literal ?? '?');
  }
  return params.length > 0 ? { sql: out, params } : { sql: out };
}

/** Refuses what D1 would, before anything of the change is sent. */
export function assertFits(statements: readonly D1Statement[]): void {
  for (const { sql, params = [] } of statements) {
    const bytes = new TextEncoder().encode(sql).length;
    if (bytes > MAX_STATEMENT_BYTES) {
      throw new Error(
        `Nothing was sent: D1 runs statements of up to ${MAX_STATEMENT_BYTES.toLocaleString('en-US')} bytes, and this one has ` +
          `${bytes.toLocaleString('en-US')} (${sql.trim().slice(0, 60)}…).`
      );
    }
    if (params.length > MAX_PARAMS) {
      throw new Error(
        `Nothing was sent: D1 takes up to ${MAX_PARAMS} values in one statement, and this one has ${params.length}.`
      );
    }
  }
}

/** The first word of the statement, in capitals. */
export function firstKeyword(sql: string): string {
  const first = tokenize(sql, 'd1').find(
    t => t.type !== 'whitespace' && t.type !== 'comment' && t.type !== 'punctuation'
  );
  return first?.value.toUpperCase() ?? '';
}

const TRANSACTION_KEYWORDS = new Set([
  'BEGIN',
  'COMMIT',
  'END',
  'ROLLBACK',
  'SAVEPOINT',
  'RELEASE'
]);

export const NO_TRANSACTIONS =
  'D1 has no transactions in a query: BEGIN, COMMIT, ROLLBACK and SAVEPOINT do not run. Leave them out. ' +
  'Each statement is saved as soon as it has run.';

export const isTransactionControl = (sql: string): boolean =>
  TRANSACTION_KEYWORDS.has(firstKeyword(sql));
