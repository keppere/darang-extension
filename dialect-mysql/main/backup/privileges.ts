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

function unquoteName(name: string): string {
  if (name.startsWith('`') && name.endsWith('`')) return name.slice(1, -1).replace(/``/g, '`');
  if (name.startsWith('"') && name.endsWith('"')) return name.slice(1, -1).replace(/""/g, '"');
  return name;
}

/**
 * Matches MySQL database pattern from a GRANT statement against an actual database name.
 * In MySQL grants, `_` and `%` are wildcards unless escaped with `\_` and `\%`.
 */
export function matchDatabasePattern(pattern: string, database: string): boolean {
  const p = unquoteName(pattern.trim());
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

interface GrantRow {
  revoked: boolean;
  privileges: ReadonlySet<string>;
  /** As written, with its quotes; `*` for every database. */
  database: string;
}

const QUOTED_NAME = '`(?:[^`]|``)*`|"(?:[^"]|"")*"';
const GRANT_ROW = new RegExp(
  `^(GRANT|REVOKE)\\s+(.+?)\\s+ON\\s+(${QUOTED_NAME}|[^\\s.]+)\\.\\*\\s+(?:TO|FROM)\\s`,
  'i'
);

/** The rows of `SHOW GRANTS` about a whole database or every one. Those about one table or routine are left out. */
function parseGrants(rows: readonly string[]): GrantRow[] {
  return rows.flatMap(row => {
    const match = GRANT_ROW.exec(row.trim());
    if (!match) return [];
    const listed = match[2].replace(/\([^)]*\)/g, '').split(',');
    return [
      {
        revoked: match[1].toUpperCase() === 'REVOKE',
        privileges: new Set(listed.map(p => p.trim().toUpperCase())),
        database: match[3]
      }
    ];
  });
}

const holds = (row: GrantRow, privilege: string): boolean =>
  row.privileges.has(privilege) ||
  row.privileges.has('ALL PRIVILEGES') ||
  row.privileges.has('ALL');

/**
 * Whether the account holds any of these privileges on this database, through it or through every database (`*.*`). MySQL 8
 * can take a right on every database back for one (`partial_revokes`): that leaves a right given on the database itself, and
 * `%` and `_` in a name are plain characters on such a server.
 */
export function grantsCover(grantRows: string[], database: string, privileges: string[]): boolean {
  const rows = parseGrants(grantRows);
  const literal = rows.some(row => row.revoked);
  const names = (row: GrantRow) =>
    literal
      ? unquoteName(row.database).toLowerCase() === database.toLowerCase()
      : matchDatabasePattern(row.database, database);
  const everywhere = rows.filter(row => !row.revoked && row.database === '*');
  const here = rows.filter(row => row.database !== '*' && names(row));
  return privileges.some(privilege => {
    if (here.some(row => !row.revoked && holds(row, privilege))) return true;
    const takenBack = here.some(row => row.revoked && holds(row, privilege));
    return !takenBack && everywhere.some(row => holds(row, privilege));
  });
}

/** Whether the account may `CREATE DATABASE` this one (null: the grants could not be read). */
export function mayCreateDatabase(grantRows: string[] | null, database: string): boolean | null {
  return grantRows === null ? null : grantsCover(grantRows, database, ['CREATE']);
}

/**
 * The kinds of object the account has no right to see all of. The server leaves the hidden ones out without an error, so a
 * database that has some looks like one that has none, or fewer.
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
  const said: string[] = [];
  // SELECT on every database shows routines too, SELECT on this one does not.
  const readsEverywhere = grantsCover(
    grantRows.filter(row => !/^GRANT\s/i.test(row.trim()) || /\sON\s+\*\.\*\s/i.test(row)),
    database,
    ['SELECT']
  );
  if (!grantsCover(grantRows, database, ROUTINE_PRIVILEGES) && !readsEverywhere) {
    said.push(
      `The source account ${has('procedure', 'function') ? 'may not see every routine' : 'cannot see routines'} (needs EXECUTE or ALTER ROUTINE privilege).`
    );
  }
  // The right to see events is on a whole database: one that is seen means all are.
  if (!has('event') && !grantsCover(grantRows, database, EVENT_PRIVILEGES)) {
    said.push('The source account cannot see events (needs the EVENT privilege).');
  }
  if (!grantsCover(grantRows, database, TRIGGER_PRIVILEGES)) {
    said.push(
      `The source account ${has('trigger') ? 'may not see every trigger' : 'cannot see triggers'} (needs the TRIGGER privilege).`
    );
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
