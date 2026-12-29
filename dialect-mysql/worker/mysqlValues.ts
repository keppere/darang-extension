// ──────────────────────────────────────────────
// mysqlValues.ts — how MySQL date/time values reach the results grid.
//
// mysql2 parses DATE/DATETIME/TIMESTAMP into a JS `Date` in the *process* zone (`timezone: 'local'`).
// For a DATETIME that is lossy (a value inside a DST gap moves, microseconds are cut, `0000-00-00`
// becomes an invalid Date), and for a TIMESTAMP it is plainly wrong: the server renders it in the
// *session* time zone, and the driver reads that text as if it were local. User queries therefore
// ask for the exact text (`dateStrings`) and the session zone is reported next to it, so the
// renderer can turn a TIMESTAMP into an instant without the adapter touching the user's session.
//
// JSON is asked for as text too (`jsonStrings`): parsed, 12345678901234567890 is rounded and an edit of another key saves that.
//
// Both are passed per user query, never on the pool: catalog reads keep the driver's defaults.
// ──────────────────────────────────────────────

import type { TemporalKind } from '@shared/types/query.types';

/** mysql2 per-query options that make DATE/DATETIME/TIMESTAMP and JSON arrive as the server's own text. */
export const MYSQL_USER_QUERY_OPTIONS = { dateStrings: true, jsonStrings: true } as const;

/** What a result column of this MySQL type name means for display, or undefined when it is not a date/time. */
export function mysqlTemporalKind(typeName: string): TemporalKind | undefined {
  switch (typeName) {
    case 'TIMESTAMP':
      return 'instant';
    case 'DATETIME':
      return 'wallclock';
    case 'DATE':
      return 'date';
    case 'TIME':
      return 'time';
    default:
      return undefined;
  }
}

/** A statement that can change the session time zone, so a cached zone must be read again. Errs towards matching: a needless re-read costs one query. */
export const CHANGES_SESSION_TIME_ZONE = /\bset\b[^;]*\btime_zone\b/i;

/**
 * The zone name a MySQL session renders TIMESTAMPs in, from `@@session.time_zone` and `@@system_time_zone`.
 * `SYSTEM` defers to the server's OS zone, which is often an abbreviation (`UTC`, `CET`, `ICT`) rather
 * than an IANA name; the renderer shows the value as stored when it cannot resolve the name.
 */
export function resolveMysqlSessionZone(
  sessionTimeZone: unknown,
  systemTimeZone: unknown
): string | undefined {
  const session = typeof sessionTimeZone === 'string' ? sessionTimeZone.trim() : '';
  if (!session) return undefined;
  if (session.toUpperCase() !== 'SYSTEM') return session;
  const system = typeof systemTimeZone === 'string' ? systemTimeZone.trim() : '';
  return system || undefined;
}
