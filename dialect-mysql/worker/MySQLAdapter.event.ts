// ──────────────────────────────────────────────
// MySQLAdapter — Scheduled event management.
// ──────────────────────────────────────────────

import type { EventInfo, EventDefinition } from '@shared/types/query.types';
import type { MySQLAdapter } from './MySQLAdapter';
import { maskMysqlNonCode } from '@ext/dialect-mysql/shared/mysqlIdent';
import { definerClause, escapeMysqlString, saveMysqlObjectSafely } from './mysqlObjectSave';

export interface MySQLAdapterEventMixin {
  getEvents(database: string): Promise<EventInfo[]>;
  getEvent(database: string, eventName: string): Promise<EventDefinition>;
  createEvent(database: string, definition: EventDefinition): Promise<void>;
  dropEvent(database: string, eventName: string): Promise<void>;
  getEventSchedulerStatus(): Promise<'ON' | 'OFF' | 'DISABLED'>;
  setEventSchedulerStatus(status: 'ON' | 'OFF'): Promise<void>;
}

function buildEventSql(
  q: (n: string) => string,
  database: string,
  eventName: string,
  definition: EventDefinition,
  opts: { definer?: string; sqlMode?: string; forceDisabled?: boolean }
): string {
  const noBackslash = (opts.sqlMode ?? '')
    .toUpperCase()
    .split(',')
    .includes('NO_BACKSLASH_ESCAPES');
  const esc = (s: string) => (noBackslash ? s.replace(/'/g, "''") : escapeMysqlString(s));

  let schedule: string;
  if (definition.type === 'ONE TIME' && definition.execute_at) {
    schedule = `AT '${esc(definition.execute_at)}'`;
  } else if (
    definition.type === 'RECURRING' &&
    definition.interval_value &&
    definition.interval_field
  ) {
    schedule = `EVERY ${definition.interval_value} ${definition.interval_field}`;
    if (definition.starts) {
      schedule += ` STARTS '${esc(definition.starts)}'`;
    }
    if (definition.ends) {
      schedule += ` ENDS '${esc(definition.ends)}'`;
    }
  } else {
    throw new Error('Invalid event schedule: missing execute_at or interval');
  }

  // Keep a validation temp event disabled and preserved so it can never fire or disappear early.
  const completion = opts.forceDisabled
    ? 'ON COMPLETION PRESERVE'
    : definition.onCompletion
      ? `ON COMPLETION ${definition.onCompletion}`
      : '';
  const comment = definition.comment ? `COMMENT '${esc(definition.comment)}'` : '';
  const status = opts.forceDisabled ? 'DISABLE' : definition.status || 'ENABLE';
  const createStmt = `CREATE ${definerClause(opts.definer)}EVENT ${q(database)}.${q(eventName)}`;

  return [
    createStmt,
    `ON SCHEDULE ${schedule}`,
    completion,
    status, // ENABLE|DISABLE|DISABLE ON SLAVE must come before COMMENT in MySQL syntax
    comment,
    `DO ${definition.body}`
  ]
    .filter(Boolean)
    .join(' ');
}

export const mysqlAdapterEventMixin: MySQLAdapterEventMixin = {
  async getEvents(this: MySQLAdapter, database: string): Promise<EventInfo[]> {
    const sql = `
      SELECT
        EVENT_NAME as name,
        STATUS as status,
        EVENT_TYPE as type,
        CAST(EXECUTE_AT AS CHAR) as execute_at,
        INTERVAL_VALUE as interval_value,
        INTERVAL_FIELD as interval_field,
        DEFINER as definer,
        EVENT_COMMENT as comment,
        CAST(CREATED AS CHAR) as created,
        CAST(STARTS AS CHAR) as starts,
        CAST(ENDS AS CHAR) as ends,
        TIME_ZONE as timezone,
        CAST(LAST_EXECUTED AS CHAR) as last_executed
      FROM information_schema.EVENTS
      WHERE EVENT_SCHEMA = ?
      ORDER BY EVENT_NAME
    `;
    // The DATETIME columns are read as text ('YYYY-MM-DD HH:MM:SS' in the event's own time zone). As JS Dates
    // they were turned into UTC ISO strings ('...T17:00:00.000Z'): wrong syntax in a CREATE EVENT, a silent
    // shift of the schedule, and the editor then showed and saved the shifted time.
    const result = await this.query<{
      name: string;
      status: string;
      type: string;
      execute_at: string | Date | null;
      interval_value: string | null;
      interval_field: string | null;
      definer: string | null;
      comment: string | null;
      created: string | Date | null;
      starts: string | Date | null;
      ends: string | Date | null;
      timezone: string | null;
      last_executed: string | Date | null;
    }>(sql, [database]);

    const formatDate = (val: string | Date | null) => {
      if (!val) return undefined;
      if (val instanceof Date) return val.toISOString();
      return String(val);
    };

    return result.rows.map(r => ({
      name: r.name,
      status: r.status as EventInfo['status'],
      type: r.type as EventInfo['type'],
      execute_at: formatDate(r.execute_at),
      interval_value: r.interval_value || undefined,
      interval_field: r.interval_field || undefined,
      definer: r.definer || undefined,
      comment: r.comment || undefined,
      created: formatDate(r.created),
      starts: formatDate(r.starts),
      ends: formatDate(r.ends),
      timezone: r.timezone || undefined,
      last_executed: formatDate(r.last_executed)
    }));
  },

  async getEvent(
    this: MySQLAdapter,
    database: string,
    eventName: string
  ): Promise<EventDefinition> {
    const q = (n: string) => this.quoteIdentifier(n);
    const result = await this.query<{ 'Create Event': string }>(
      `SHOW CREATE EVENT ${q(database)}.${q(eventName)}`
    );
    const raw = result.rows[0]?.['Create Event'] || '';
    const masked = maskMysqlNonCode(raw);

    // Extract body after the header's DO keyword (masked so quoted names/comments containing DO don't match).
    const doMatch = /\bDO\b/i.exec(masked);
    const body = doMatch ? raw.slice(doMatch.index + doMatch[0].length).trim() : raw;
    const headerMasked = doMatch ? masked.slice(0, doMatch.index) : masked;

    const info = await this.getEvents(database);
    const found = info.find(e => e.name === eventName);

    const completionMatch = headerMasked.match(/ON COMPLETION\s+(NOT PRESERVE|PRESERVE)/i);
    const commentKw = /\bCOMMENT\s+'/i.exec(headerMasked);
    let fallbackComment: string | undefined;
    if (commentKw) {
      const start = commentKw.index + commentKw[0].length;
      const closeIdx = headerMasked.indexOf("'", start);
      if (closeIdx !== -1) {
        fallbackComment = raw.slice(start, closeIdx).replace(/''/g, "'").replace(/\\(.)/g, '$1');
      }
    }

    return {
      name: eventName,
      body,
      type: found?.type || 'ONE TIME',
      status: (found?.status === 'ENABLED'
        ? 'ENABLE'
        : found?.status === 'SLAVESIDE_DISABLED' || found?.status === 'REPLICA_SIDE_DISABLED'
          ? 'DISABLE ON SLAVE'
          : 'DISABLE') as EventDefinition['status'],
      execute_at: found?.execute_at,
      interval_value: found?.interval_value,
      interval_field: found?.interval_field,
      starts: found?.starts,
      ends: found?.ends,
      timezone: found?.timezone,
      onCompletion:
        (completionMatch?.[1]?.toUpperCase() as EventDefinition['onCompletion']) || 'NOT PRESERVE',
      // information_schema holds the exact text; the SHOW CREATE EVENT match is still SQL-escaped ('' and \\)
      comment: found?.comment ?? fallbackComment,
      definer: found?.definer,
      last_executed: found?.last_executed
    };
  },

  async createEvent(
    this: MySQLAdapter,
    database: string,
    definition: EventDefinition
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    // Validate schedule before hitting the database so an invalid definition never touches an existing event.
    buildEventSql(q, database, definition.name, definition, { definer: definition.definer });

    await saveMysqlObjectSafely(this, {
      kind: 'EVENT',
      database,
      oldName: definition.name,
      newName: definition.name,
      overrideSettings: {
        timeZone: definition.timezone,
        definer: definition.definer
      },
      buildTempSql: (tempName, effective) =>
        buildEventSql(q, database, tempName, definition, {
          definer: effective.definer,
          sqlMode: effective.sqlMode,
          forceDisabled: true
        }),
      buildFinalSql: effective =>
        buildEventSql(q, database, definition.name, definition, {
          definer: effective.definer,
          sqlMode: effective.sqlMode
        })
    });
  },

  async dropEvent(this: MySQLAdapter, database: string, eventName: string): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    await this.query(`DROP EVENT IF EXISTS ${q(database)}.${q(eventName)}`);
  },

  async getEventSchedulerStatus(this: MySQLAdapter): Promise<'ON' | 'OFF' | 'DISABLED'> {
    try {
      const result = await this.query<{ Variable_name: string; Value: string }>(
        "SHOW VARIABLES LIKE 'event_scheduler'"
      );
      const val = result.rows[0]?.Value || 'OFF';
      return val.toUpperCase() as 'ON' | 'OFF' | 'DISABLED';
    } catch {
      return 'OFF';
    }
  },

  async setEventSchedulerStatus(this: MySQLAdapter, status: 'ON' | 'OFF'): Promise<void> {
    await this.query(`SET GLOBAL event_scheduler = ${status}`);
  }
};
