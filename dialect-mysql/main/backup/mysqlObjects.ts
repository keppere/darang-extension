// MySQL tables' structure and every non-table object (views, routines, triggers, events) are mirrored by their own
// `SHOW CREATE` text: the same server version wrote both sides, so equal objects print equal text. The text is
// normalised (DEFINER stripped, AUTO_INCREMENT dropped, an event's status mapped) before two sides are compared.

import { stripDefinerClause } from '@ext/dialect-mysql/shared/mysqlDump';
import { log as rootLog } from '@host/main/log';
import {
  refLabel,
  type EventStatus,
  type ObjectDefinition,
  type ObjectKind,
  type ObjectRef,
  type SqlQuery
} from '@host/main/backup';
import { bestEffort } from '@shared/utils/async';
import { TARGET_SESSION_MYSQL } from './mysqlSession';

const log = rootLog.child('backup');

/** Drop order is the reverse of create order: what depends on the most goes first. */
export const DROP_ORDER: readonly ObjectKind[] = [
  'event',
  'trigger',
  'view',
  'function',
  'procedure',
  'table'
];

const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v));

export async function listObjects(query: SqlQuery, database: string): Promise<ObjectRef[]> {
  const [tables, routines, triggers, events] = await Promise.all([
    query(
      `SELECT TABLE_NAME AS name, TABLE_TYPE AS kind FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME`,
      [database]
    ),
    query(
      `SELECT ROUTINE_NAME AS name, ROUTINE_TYPE AS kind FROM information_schema.ROUTINES
        WHERE ROUTINE_SCHEMA = ? ORDER BY ROUTINE_NAME`,
      [database]
    ),
    query(
      `SELECT TRIGGER_NAME AS name, EVENT_OBJECT_TABLE AS tbl FROM information_schema.TRIGGERS
        WHERE TRIGGER_SCHEMA = ? ORDER BY ACTION_ORDER, TRIGGER_NAME`,
      [database]
    ),
    query(
      `SELECT EVENT_NAME AS name FROM information_schema.EVENTS
        WHERE EVENT_SCHEMA = ? ORDER BY EVENT_NAME`,
      [database]
    )
  ]);
  const refs: ObjectRef[] = [];
  for (const r of tables.rows) {
    // BASE TABLE and VIEW; SYSTEM VIEW never appears in a user schema.
    refs.push({ kind: str(r.kind).toUpperCase() === 'VIEW' ? 'view' : 'table', name: str(r.name) });
  }
  for (const r of routines.rows) {
    refs.push({
      kind: str(r.kind).toUpperCase() === 'FUNCTION' ? 'function' : 'procedure',
      name: str(r.name)
    });
  }
  for (const r of triggers.rows) {
    refs.push({ kind: 'trigger', name: str(r.name), table: str(r.tbl) });
  }
  for (const r of events.rows) {
    refs.push({ kind: 'event', name: str(r.name) });
  }
  return refs;
}

/**
 * A copied event would run on the replica's own scheduler and write to the replica, so the mirror would drift.
 * An enabled event is therefore stored `DISABLE ON SLAVE` on the replica, and a disabled one stays disabled.
 * The mapping is its own inverse, so mirroring back (a swapped direction) restores the original status.
 */
export function mirrorEventStatus(status: EventStatus): EventStatus {
  if (status === 'ENABLE') return 'DISABLE ON SLAVE';
  if (status === 'DISABLE ON SLAVE') return 'ENABLE';
  return 'DISABLE';
}

const EVENT_STATUS_PLACEHOLDER = '@@EVENT_STATUS@@';

/**
 * Finds the status clause of a `SHOW CREATE EVENT` text: the first ENABLE / DISABLE outside any quote, which always
 * comes before the body (`DO`). Quoted names, comments and the schedule's literals are skipped.
 */
export function splitEventStatus(ddl: string): { pattern: string; status: EventStatus } | null {
  let i = 0;
  while (i < ddl.length) {
    const ch = ddl[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      i = skipQuoted(ddl, i);
      continue;
    }
    if (/[A-Za-z_]/.test(ch) && (i === 0 || !/[A-Za-z0-9_$]/.test(ddl[i - 1]))) {
      const word = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(ddl.slice(i))![0];
      const upper = word.toUpperCase();
      if (upper === 'DO') return null;
      if (upper === 'ENABLE') {
        return {
          pattern: ddl.slice(0, i) + EVENT_STATUS_PLACEHOLDER + ddl.slice(i + word.length),
          status: 'ENABLE'
        };
      }
      if (upper === 'DISABLE') {
        // MySQL 8.2+ prints REPLICA where older servers and MariaDB print SLAVE; both mean the same.
        const onSlave = /^DISABLE\s+ON\s+(?:SLAVE|REPLICA)\b/i.exec(ddl.slice(i));
        const length = onSlave ? onSlave[0].length : word.length;
        return {
          pattern: ddl.slice(0, i) + EVENT_STATUS_PLACEHOLDER + ddl.slice(i + length),
          status: onSlave ? 'DISABLE ON SLAVE' : 'DISABLE'
        };
      }
      i += word.length;
      continue;
    }
    i += 1;
  }
  return null;
}

/** Index just past the quoted run that starts at `start` (backslash and doubled-quote escapes are honoured). */
function skipQuoted(text: string, start: number): number {
  const quote = text[start];
  let i = start + 1;
  while (i < text.length) {
    if (text[i] === '\\' && quote !== '`') {
      i += 2;
      continue;
    }
    if (text[i] === quote) {
      if (text[i + 1] === quote) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i += 1;
  }
  return text.length;
}

/**
 * A routine or trigger typed as one statement with a closing `;` is stored with that `;`, but the server keeps no
 * trailing `;` on the copy created from the same text: the two differ forever unless the signature ignores it.
 */
export function withoutTrailingSemicolon(ddl: string): string {
  return ddl.replace(/[\s;]+$/, '');
}

function normaliseTableDdl(ddl: string): string {
  // The counter moves on its own with every insert; it is set separately after the data is in.
  return ddl.replace(/\sAUTO_INCREMENT=\d+/i, '');
}

export function autoIncrementOf(ddl: string): string | null {
  return /\sAUTO_INCREMENT=(\d+)/i.exec(ddl)?.[1] ?? null;
}

/**
 * `side` says which server the text came from: an event's status on the replica is read back through the inverse
 * mapping, so a mirrored event and its source have the same signature.
 */
export async function readDefinition(
  query: SqlQuery,
  database: string,
  ref: ObjectRef,
  side: 'source' | 'target',
  q: (n: string) => string
): Promise<ObjectDefinition | null> {
  const qualified = `${q(database)}.${q(ref.name)}`;
  switch (ref.kind) {
    case 'table': {
      const rows = (await query(`SHOW CREATE TABLE ${qualified}`)).rows;
      const ddl = str(rows[0]?.['Create Table']);
      if (!ddl) return null;
      return { ref, ddl, signature: normaliseTableDdl(ddl) };
    }
    case 'view': {
      const rows = (await query(`SHOW CREATE VIEW ${qualified}`)).rows;
      const text = rows[0]?.['Create View'];
      if (text === null || text === undefined || text === '') return null;
      const ddl = stripDefinerClause(str(text));
      return { ref, ddl, signature: ddl };
    }
    case 'procedure':
    case 'function': {
      const label = ref.kind === 'procedure' ? 'PROCEDURE' : 'FUNCTION';
      const rows = (await query(`SHOW CREATE ${label} ${qualified}`)).rows;
      // NULL when the account may not see the body: unknown, which is not the same as absent.
      const text = rows[0]?.[ref.kind === 'procedure' ? 'Create Procedure' : 'Create Function'];
      if (text === null || text === undefined || text === '') return null;
      const ddl = stripDefinerClause(str(text));
      const sqlMode = str(rows[0]?.sql_mode);
      return { ref, ddl, sqlMode, signature: `${sqlMode}\n${withoutTrailingSemicolon(ddl)}` };
    }
    case 'trigger': {
      const rows = (await query(`SHOW CREATE TRIGGER ${qualified}`)).rows;
      const text = rows[0]?.['SQL Original Statement'];
      if (text === null || text === undefined || text === '') return null;
      const ddl = stripDefinerClause(str(text));
      const sqlMode = str(rows[0]?.sql_mode);
      return { ref, ddl, sqlMode, signature: `${sqlMode}\n${withoutTrailingSemicolon(ddl)}` };
    }
    case 'event': {
      const rows = (await query(`SHOW CREATE EVENT ${qualified}`)).rows;
      const text = rows[0]?.['Create Event'];
      if (text === null || text === undefined || text === '') return null;
      const ddl = stripDefinerClause(str(text));
      const split = splitEventStatus(ddl);
      if (!split) return null;
      const sqlMode = str(rows[0]?.sql_mode);
      const timeZone = str(rows[0]?.time_zone);
      // The source's own status, whichever side this was read from.
      const sourceStatus = side === 'source' ? split.status : mirrorEventStatus(split.status);
      return {
        ref,
        ddl,
        sqlMode,
        timeZone,
        eventStatus: split.status,
        signature: `${sqlMode}\n${timeZone}\n${sourceStatus}\n${withoutTrailingSemicolon(split.pattern)}`
      };
    }
    default:
      throw new Error(`MySQL has no ${ref.kind} to read.`);
  }
}

export function dropStatement(ref: ObjectRef, q: (n: string) => string): string {
  const name = q(ref.name);
  switch (ref.kind) {
    case 'table':
      return `DROP TABLE IF EXISTS ${name}`;
    case 'view':
      return `DROP VIEW IF EXISTS ${name}`;
    case 'procedure':
      return `DROP PROCEDURE IF EXISTS ${name}`;
    case 'function':
      return `DROP FUNCTION IF EXISTS ${name}`;
    case 'trigger':
      return `DROP TRIGGER IF EXISTS ${name}`;
    case 'event':
      return `DROP EVENT IF EXISTS ${name}`;
    default:
      throw new Error(`MySQL has no ${ref.kind} to drop.`);
  }
}

/** Only a statement that creates the kind of object it is being used for is ever run on the destination. */
const CREATE_PATTERNS: Partial<Record<ObjectKind, RegExp>> = {
  table: /^\s*CREATE\s+(?:TEMPORARY\s+)?TABLE\b/i,
  view: /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:ALGORITHM\s*=\s*\w+\s+)?(?:SQL\s+SECURITY\s+\w+\s+)?VIEW\b/i,
  procedure: /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?PROCEDURE\b/i,
  function: /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:AGGREGATE\s+)?FUNCTION\b/i,
  trigger: /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?TRIGGER\b/i,
  event: /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?EVENT\b/i
};

export function assertCreateStatement(ref: ObjectRef, ddl: string): void {
  const pattern = CREATE_PATTERNS[ref.kind];
  if (!pattern || !pattern.test(ddl)) {
    throw new Error(
      `Refused to run the definition of ${refLabel(ref)}: it is not a CREATE statement.`
    );
  }
}

/** ER_WRONG_VALUE_FOR_VAR: a variable cannot take that value (a sql_mode this release does not know). */
function isWrongValueForVar(err: unknown): boolean {
  const e = err as { errno?: number; code?: string };
  return e?.errno === 1231 || e?.code === 'ER_WRONG_VALUE_FOR_VAR';
}

/**
 * Sets the session's sql_mode to what an object was created with. A release that dropped a mode (`NO_AUTO_CREATE_USER` is
 * gone in 8.0, and 8.0 removed `NO_FIELD_OPTIONS` and the like) refuses the whole list: the modes it does not know mean
 * nothing there, so the object is created under the ones it does.
 */
async function setSessionSqlMode(query: SqlQuery, mode: string): Promise<void> {
  try {
    await query('SET SESSION sql_mode = ?', [mode]);
    return;
  } catch (err) {
    if (!isWrongValueForVar(err)) throw err;
  }
  const accepted: string[] = [];
  for (const one of mode.split(',').filter(Boolean)) {
    try {
      await query('SET SESSION sql_mode = ?', [one]);
      accepted.push(one);
    } catch (err) {
      if (!isWrongValueForVar(err)) throw err;
    }
  }
  await query('SET SESSION sql_mode = ?', [accepted.join(',')]);
}

/**
 * Drops (when present) and creates one object on the destination. Triggers and events have no schema
 * qualifier in their text, and the session is already in the database. The session's `sql_mode` (and an event's
 * time zone) are set for the CREATE and put back, because they are stored with the object.
 */
export async function createOnTarget(
  query: SqlQuery,
  def: ObjectDefinition,
  q: (n: string) => string
): Promise<void> {
  assertCreateStatement(def.ref, def.ddl);
  let ddl = def.ddl;
  if (def.ref.kind === 'event') {
    const split = splitEventStatus(def.ddl);
    if (!split) throw new Error(`Event ${def.ref.name} has no readable status clause.`);
    ddl = split.pattern.replace(EVENT_STATUS_PLACEHOLDER, mirrorEventStatus(split.status));
  }
  await query(dropStatement(def.ref, q));
  const changesMode = def.sqlMode !== undefined;
  const changesZone = def.timeZone !== undefined && def.timeZone !== '';
  try {
    if (changesMode) await setSessionSqlMode(query, def.sqlMode!);
    if (changesZone) await query('SET SESSION time_zone = ?', [def.timeZone]);
    await query(ddl);
  } finally {
    if (changesMode) {
      await bestEffort(
        query('SET SESSION sql_mode = ?', [TARGET_SESSION_MYSQL.sqlMode]),
        'restore the session sql_mode',
        log
      );
    }
    if (changesZone) {
      await bestEffort(
        query('SET SESSION time_zone = ?', [TARGET_SESSION_MYSQL.timeZone]),
        'restore the session time_zone',
        log
      );
    }
  }
}
