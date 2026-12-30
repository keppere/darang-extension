// Pure helpers for proving whether an object is absent or inaccessible, and checking
// whether MySQL/MariaDB grants cover an object kind.

import type { ObjectKind, ObjectRef } from '@host/main/backup';

export const ERRNO_ABSENT_TABLE = 1146; // ER_NO_SUCH_TABLE
export const ERRNO_ABSENT_TRIGGER = 1360; // ER_TRG_DOES_NOT_EXIST
export const ERRNO_ACCESS_DENIED = 1227; // ER_SPECIFIC_ACCESS_DENIED_ERROR
export const ERRNO_DB_ACCESS_DENIED = 1044; // ER_DBACCESS_DENIED_ERROR
export const ERRNO_TABLE_ACCESS_DENIED = 1142; // ER_TABLEACCESS_DENIED_ERROR
export const ERRNO_NO_SUCH_ROUTINE = 1305; // ER_SP_DOES_NOT_EXIST
export const ERRNO_MARIADB_NO_SUCH_EVENT = 1539; // ER_EVENT_DOES_NOT_EXIST (MariaDB)

// CREATE ROUTINE is not here on purpose: it lets an account define routines, not see the ones others made.
export const ROUTINE_PRIVILEGES = ['ALL PRIVILEGES', 'EXECUTE', 'ALTER ROUTINE', 'SHOW_ROUTINE'];

export const EVENT_PRIVILEGES = ['ALL PRIVILEGES', 'EVENT'];

export const TRIGGER_PRIVILEGES = ['ALL PRIVILEGES', 'TRIGGER'];

export const TABLE_PRIVILEGES = ['ALL PRIVILEGES', 'SELECT'];

export const VIEW_PRIVILEGES = ['ALL PRIVILEGES', 'SELECT', 'SHOW VIEW'];

export const CODE_TO_ERRNO: Record<string, number> = {
  ER_DBACCESS_DENIED_ERROR: 1044,
  ER_TABLEACCESS_DENIED_ERROR: 1142,
  ER_NO_SUCH_TABLE: 1146,
  ER_SPECIFIC_ACCESS_DENIED_ERROR: 1227,
  ER_SP_DOES_NOT_EXIST: 1305,
  ER_TRG_DOES_NOT_EXIST: 1360,
  ER_EVENT_DOES_NOT_EXIST: 1539
};

/**
 * Extracts a numeric MySQL/MariaDB error number from an error object.
 * Checks `errno`, `code`, and the standard parenthesized suffix produced by `enrichMysqlError`.
 */
export function extractErrno(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const e = err as { errno?: unknown; code?: unknown; message?: unknown };
  if (typeof e.errno === 'number') return e.errno;
  if (typeof e.errno === 'string' && /^\d+$/.test(e.errno)) return parseInt(e.errno, 10);
  if (typeof e.code === 'number') return e.code;
  if (typeof e.code === 'string') {
    if (/^\d+$/.test(e.code)) return parseInt(e.code, 10);
    if (e.code in CODE_TO_ERRNO) return CODE_TO_ERRNO[e.code];
  }
  if (typeof e.message === 'string') {
    // Check enrichMysqlError pattern: e.g. (ER_NO_SUCH_TABLE, 1146, SQLSTATE 42S02) or (1146)
    const suffix = /\(([^()]+)\)$/.exec(e.message);
    if (suffix) {
      const parts = suffix[1].split(',').map(s => s.trim());
      for (const p of parts) {
        if (/^\d+$/.test(p)) return parseInt(p, 10);
        if (p in CODE_TO_ERRNO) return CODE_TO_ERRNO[p];
      }
    }
    const errnoMatch = /\berrno\s*[:=]\s*(\d+)/i.exec(e.message);
    if (errnoMatch) return parseInt(errnoMatch[1], 10);
  }
  return undefined;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Matches MySQL database pattern from a GRANT statement against an actual database name.
 * In MySQL grants, `_` and `%` are wildcards unless escaped with `\_` and `\%`.
 */
export function matchDatabasePattern(pattern: string, database: string): boolean {
  let p = pattern.trim();
  if ((p.startsWith('`') && p.endsWith('`')) || (p.startsWith('"') && p.endsWith('"'))) {
    p = p.slice(1, -1).replace(/``/g, '`').replace(/""/g, '"');
  }
  let regexStr = '^';
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === '\\' && i + 1 < p.length) {
      const next = p[i + 1];
      if (next === '_' || next === '%' || next === '\\') {
        regexStr += escapeRegExp(next);
        i++;
        continue;
      }
    }
    if (ch === '%') {
      regexStr += '.*';
    } else if (ch === '_') {
      regexStr += '.';
    } else {
      regexStr += escapeRegExp(ch);
    }
  }
  regexStr += '$';
  return new RegExp(regexStr, 'i').test(database);
}

/**
 * Parses SHOW GRANTS rows to determine if the account holds any of the requested
 * privileges globally (*.*) or on the specified database.
 */
export function grantsCover(grantRows: string[], database: string, privileges: string[]): boolean {
  const targetPrivs = new Set(privileges.map(p => p.toUpperCase().trim()));
  targetPrivs.add('ALL PRIVILEGES');
  targetPrivs.add('ALL');

  for (const row of grantRows) {
    const match = /^GRANT\s+(.+?)\s+ON\s+(.+?)\s+TO\b/i.exec(row.trim());
    if (!match) continue;

    const privPart = match[1];
    const target = match[2].trim();

    // Check scope: must be global (*.*) or database-level (`db`.* or db.*)
    let scopeMatches = false;
    if (target === '*.*') {
      scopeMatches = true;
    } else if (target.endsWith('.*')) {
      const dbPart = target.slice(0, -2).trim();
      if (dbPart === '*' || matchDatabasePattern(dbPart, database)) {
        scopeMatches = true;
      }
    }

    if (!scopeMatches) continue;

    // Extract granted privileges
    const cleanedPrivPart = privPart.replace(/\([^)]*\)/g, '');
    const grantedList = cleanedPrivPart.split(',').map(s => s.trim().toUpperCase());

    for (const g of grantedList) {
      if (targetPrivs.has(g)) return true;
    }
  }

  return false;
}

/** Whether the account may `CREATE DATABASE` this one (null: the grants could not be read). */
export function mayCreateDatabase(grantRows: string[] | null, database: string): boolean | null {
  if (grantRows === null) return null;
  // MySQL 8 with partial_revokes: a right on every database, taken back for one.
  const revoked = grantRows
    .filter(row => /^REVOKE\s/i.test(row.trim()))
    .map(row =>
      row
        .trim()
        .replace(/^REVOKE\s/i, 'GRANT ')
        .replace(/\sFROM\s/i, ' TO ')
    );
  return (
    grantsCover(grantRows, database, ['CREATE']) && !grantsCover(revoked, database, ['CREATE'])
  );
}

/**
 * The kinds of object the source shows none of and the account has no right to see. The server hides them without an
 * error, so a database that has some looks like one that has none.
 */
export function unseenKindWarnings(
  grantRows: string[] | null,
  database: string,
  sourceRefs: readonly ObjectRef[]
): string[] {
  const has = (...kinds: ObjectKind[]) => sourceRefs.some(r => kinds.includes(r.kind));
  if (grantRows === null) {
    return [
      'It could not be checked whether the source account can see every trigger, event and routine.'
    ];
  }
  const everywhere = grantRows.filter(row => /\sON\s+\*\.\*\s/i.test(row));
  const said: string[] = [];
  if (
    !has('procedure', 'function') &&
    !grantsCover(grantRows, database, ROUTINE_PRIVILEGES) &&
    // SELECT on every database shows routines too.
    !grantsCover(everywhere, database, ['SELECT'])
  ) {
    said.push('The source account cannot see routines (needs EXECUTE or ALTER ROUTINE privilege).');
  }
  if (!has('event') && !grantsCover(grantRows, database, EVENT_PRIVILEGES)) {
    said.push('The source account cannot see events (needs the EVENT privilege).');
  }
  if (!has('trigger') && !grantsCover(grantRows, database, TRIGGER_PRIVILEGES)) {
    said.push('The source account cannot see triggers (needs the TRIGGER privilege).');
  }
  return said;
}

export function unprovenDropWarning(kind: ObjectKind, count: number): string {
  const plural = count !== 1;
  const itThem = plural ? 'them' : 'it';
  switch (kind) {
    case 'trigger':
      return `${count} trigger${plural ? 's' : ''} on the destination ${plural ? 'were' : 'was'} left in place: the source account cannot be shown to see ${itThem} (it needs the TRIGGER privilege).`;
    case 'event':
      return `${count} event${plural ? 's' : ''} on the destination ${plural ? 'were' : 'was'} left in place: the source account cannot be shown to see ${itThem} (it needs the EVENT privilege).`;
    case 'function':
      return `${count} function${plural ? 's' : ''} on the destination ${plural ? 'were' : 'was'} left in place: the source account cannot be shown to see ${itThem} (it needs routine privileges such as EXECUTE or ALTER ROUTINE).`;
    case 'procedure':
      return `${count} procedure${plural ? 's' : ''} on the destination ${plural ? 'were' : 'was'} left in place: the source account cannot be shown to see ${itThem} (it needs routine privileges such as EXECUTE or ALTER ROUTINE).`;
    case 'table':
      return `${count} table${plural ? 's' : ''} on the destination ${plural ? 'were' : 'was'} left in place: the source account cannot be shown to see ${itThem} (it needs the SELECT privilege).`;
    case 'view':
      return `${count} view${plural ? 's' : ''} on the destination ${plural ? 'were' : 'was'} left in place: the source account cannot be shown to see ${itThem} (it needs the SHOW VIEW or SELECT privilege).`;
    default:
      return `${count} ${kind}${plural ? 's' : ''} on the destination ${plural ? 'were' : 'was'} left in place: the source account cannot be shown to see ${itThem}.`;
  }
}
