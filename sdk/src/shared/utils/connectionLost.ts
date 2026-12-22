// ──────────────────────────────────────────────
// connectionLost.ts — Pure helper to detect connection-lost errors
// ──────────────────────────────────────────────

const CONNECTION_ERROR_CODES = new Set([
  // Node network errors
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ECONNABORTED',
  // Backtick-quoting server dialect
  'PROTOCOL_CONNECTION_LOST',
  'ER_SERVER_SHUTDOWN',
  '2006',
  '2013',
  // SQL Server
  'ESOCKET',
  'ECONNCLOSED',
  // SQLSTATE
  '57P01',
  '57P02',
  '57P03',
  // Search engine (HTTP/REST)
  'ConnectionError'
]);

const CONNECTION_MESSAGE_PATTERNS = [
  // Node codes in message (e.g. "connect ECONNREFUSED 127.0.0.1:3306")
  /\b(ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|ENOTFOUND|EHOSTUNREACH|ECONNABORTED)\b/i,
  // Backtick-quoting server dialect
  /\b(PROTOCOL_CONNECTION_LOST|ER_SERVER_SHUTDOWN)\b/i,
  /server has gone away/i,
  /lost connection to (?:[a-z0-9_-]+\s+)?server/i,
  // SQLSTATE class 08 and 57P01/57P02/57P03 in message
  /SQLSTATE\s+08[0-9A-Z]{3}\b/i,
  /SQLSTATE\s+57P0[123]\b/i,
  /terminating connection due to administrator command/i,
  /connection terminated unexpectedly/i,
  /server closed the connection unexpectedly/i,
  // SQL Server
  /\b(ESOCKET|ECONNCLOSED)\b/i,
  /connection is closed/i,
  // Search engine (HTTP/REST)
  /\bConnectionError\b/i,
  // The database's tunnel went away (the tunnel extension words this)
  /\bSSH tunnel to ".*" was closed\b/
];

function isConnectionCode(code: string): boolean {
  const trimmed = code.trim();
  if (CONNECTION_ERROR_CODES.has(trimmed)) {
    return true;
  }
  // SQLSTATE class 08: 5 alphanumeric characters starting with '08'
  if (/^08[0-9A-Z]{3}$/i.test(trimmed)) {
    return true;
  }
  return false;
}

function matchesConnectionMessage(message: string): boolean {
  return CONNECTION_MESSAGE_PATTERNS.some(pattern => pattern.test(message));
}

/**
 * Identify if an error represents a lost connection to the database server.
 * Matches on `code` first, then on message text.
 * A syntax error, a missing table, or a permission error is NOT connection-class.
 */
export function isConnectionLostError(
  err: { code?: string; message?: string } | string | unknown
): boolean {
  if (!err) return false;

  if (typeof err === 'string') {
    if (isConnectionCode(err)) {
      return true;
    }
    return matchesConnectionMessage(err);
  }

  if (typeof err === 'object') {
    const candidate = err as {
      code?: unknown;
      errno?: unknown;
      sqlState?: unknown;
      name?: unknown;
      message?: unknown;
    };

    // 1. Match on code first (code, errno, sqlState, name)
    const codeVal = candidate.code !== undefined ? String(candidate.code) : undefined;
    if (codeVal && isConnectionCode(codeVal)) {
      return true;
    }

    const errnoVal = candidate.errno !== undefined ? String(candidate.errno) : undefined;
    if (errnoVal && isConnectionCode(errnoVal)) {
      return true;
    }

    const sqlStateVal = candidate.sqlState !== undefined ? String(candidate.sqlState) : undefined;
    if (sqlStateVal && isConnectionCode(sqlStateVal)) {
      return true;
    }

    const nameVal = candidate.name !== undefined ? String(candidate.name) : undefined;
    if (nameVal && isConnectionCode(nameVal)) {
      return true;
    }

    // 2. Then match on message text
    if (typeof candidate.message === 'string') {
      return matchesConnectionMessage(candidate.message);
    }
  }

  return false;
}
