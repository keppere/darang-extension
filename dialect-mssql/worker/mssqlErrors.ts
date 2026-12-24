// ──────────────────────────────────────────────
// mssqlErrors.ts — format and enrich SQL Server / tedious errors.
// ──────────────────────────────────────────────

import { errorCode, errorMessage } from '@shared/utils/errors';

export interface MssqlErrorToken {
  number?: number;
  class?: number;
  state?: number;
  lineNumber?: number;
  procName?: string;
  serverName?: string;
  message: string;
}

/**
 * Format a SQL Server error token into standard SSMS-style diagnostic text:
 * "Msg 208, Level 16, State 1, Line 3\nInvalid object name 'foo'."
 */
export function formatMssqlError(token: MssqlErrorToken): string {
  const parts: string[] = [];
  if (token.number !== undefined) parts.push(`Msg ${token.number}`);
  if (token.class !== undefined) parts.push(`Level ${token.class}`);
  if (token.state !== undefined) parts.push(`State ${token.state}`);
  if (token.procName) parts.push(`Procedure ${token.procName}`);
  if (token.lineNumber !== undefined && token.lineNumber > 0) {
    parts.push(`Line ${token.lineNumber}`);
  }

  const header = parts.length > 0 ? parts.join(', ') + '\n' : '';
  return `${header}${token.message}`;
}

/**
 * Wrap a tedious error or error token into an Error instance with attached
 * code (SQL Server error number) and lineNumber for editor markers.
 */
export function enrichMssqlError(err: unknown): Error & { code?: string; lineNumber?: number } {
  if (!err) return new Error('Unknown SQL Server error');

  const e = err as {
    number?: number;
    class?: number;
    state?: number;
    lineNumber?: number;
    procName?: string;
    serverName?: string;
    message?: string;
    code?: string;
  };

  // Node reports a failed multi-address connect as an AggregateError whose own message is empty;
  // the useful part (ECONNREFUSED, ETIMEDOUT…) lives in `errors`.
  // A statement refused with several messages arrives the same way; its first number names the cause.
  const nested = (err as { errors?: Array<{ message?: string; code?: string; number?: number }> })
    .errors;
  if (Array.isArray(nested) && nested.length > 0 && !e.message) {
    e.message = nested
      .map(n => [n.code, n.message].filter(Boolean).join(' '))
      .filter(Boolean)
      .join('; ');
    e.code = e.code ?? nested.find(n => n.code)?.code;
  }

  const nestedNumber = Array.isArray(nested)
    ? nested.find(n => n.number !== undefined)?.number
    : undefined;

  const formattedMsg = formatMssqlError({
    number: e.number,
    class: e.class,
    state: e.state,
    lineNumber: e.lineNumber,
    procName: e.procName,
    serverName: e.serverName,
    message: e.message || String(err)
  });

  const error = new Error(formattedMsg) as Error & { code?: string; lineNumber?: number };
  if (e.number !== undefined) {
    // Prefixed so a SQL Server error number can't collide with another dialect's bare numeric
    // code crossing the same worker-boundary `err.code` channel.
    error.code = `MSSQL_${e.number}`;
  } else if (nestedNumber !== undefined && (!e.code || e.code === 'EREQUEST')) {
    error.code = `MSSQL_${nestedNumber}`;
  } else if (e.code) {
    error.code = String(e.code);
  }
  if (e.lineNumber !== undefined && e.lineNumber > 0) {
    error.lineNumber = e.lineNumber;
  }
  return error;
}

/** Msg 5030 says a database "could not be exclusively locked", not that somebody is connected to it. */
export function explainDatabaseInUse(err: unknown, database: string): unknown {
  if (errorCode(err) !== 'MSSQL_5030') return err;
  return Object.assign(
    new Error(
      `Cannot change "${database}": other sessions are connected to it, and SQL Server needs it to itself for this. ` +
        `Disconnect them, then try again.\n${errorMessage(err)}`,
      { cause: err }
    ),
    { code: 'MSSQL_5030' }
  );
}

/** Server messages that say why a login was refused beyond the generic "Login failed for user". */
const LOGIN_REFUSAL_REASONS = new Set([4060, 4064, 911, 18456]);

/**
 * When the login is refused because the requested database cannot be opened, tedious reports only
 * `ELOGIN: Login failed for user 'sa'` and the real reason (Msg 4060 "Cannot open database …") arrives as
 * an earlier info message. Showing just the login failure sends the user hunting for a password problem
 * that does not exist, so a collected 4060/4064/911 replaces it.
 */
export function explainLoginFailure(
  err: unknown,
  serverMessages: MssqlErrorToken[]
): Error & { code?: string; lineNumber?: number } {
  const reason = serverMessages.find(
    m => m.number !== undefined && m.number !== 18456 && LOGIN_REFUSAL_REASONS.has(m.number)
  );
  return enrichMssqlError(reason ?? err);
}
