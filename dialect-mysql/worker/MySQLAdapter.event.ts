// ──────────────────────────────────────────────
// MySQLAdapter — Scheduled event management.
// ──────────────────────────────────────────────

import type { EventInfo, EventDefinition } from '@shared/types/query.types';
import type { MySQLAdapter } from './MySQLAdapter';
import { maskMysqlNonCode, quoteMysqlText } from '@ext/dialect-mysql/shared/mysqlIdent';
import {
  definerClause,
  effectiveSettings,
  objectSettings,
  readObjectSessionSettings
} from './mysqlObjectSave';

export interface MySQLAdapterEventMixin {
  getEvents(database: string): Promise<EventInfo[]>;
  getEvent(database: string, eventName: string): Promise<EventDefinition>;
  createEvent(database: string, definition: EventDefinition, originalName?: string): Promise<void>;
  dropEvent(database: string, eventName: string): Promise<void>;
  getEventSchedulerStatus(): Promise<'ON' | 'OFF' | 'DISABLED'>;
  setEventSchedulerStatus(status: 'ON' | 'OFF'): Promise<void>;
}

/** The CREATE of a new event, or the one ALTER that gives `originalName` its new name, schedule and body, or none of them. */
function buildEventSql(
  q: (n: string) => string,
  database: string,
  definition: EventDefinition,
  opts: { definer?: string; sqlMode?: string; originalName?: string }
): string {
  const text = (value: string) => quoteMysqlText(value, opts.sqlMode);

  let schedule: string;
  if (definition.type === 'ONE TIME' && definition.execute_at) {
    schedule = `AT ${text(definition.execute_at)}`;
  } else if (
    definition.type === 'RECURRING' &&
    definition.interval_value &&
    definition.interval_field
  ) {
    schedule = `EVERY ${definition.interval_value} ${definition.interval_field}`;
    if (definition.starts) {
      schedule += ` STARTS ${text(definition.starts)}`;
    }
    if (definition.ends) {
      schedule += ` ENDS ${text(definition.ends)}`;
    }
  } else {
    throw new Error('Invalid event schedule: missing execute_at or interval');
  }

  const completion = definition.onCompletion ? `ON COMPLETION ${definition.onCompletion}` : '';
  const { originalName } = opts;
  // An ALTER without a comment keeps the old one.
  const comment =
    definition.comment || originalName ? `COMMENT ${text(definition.comment ?? '')}` : '';
  const status = definition.status || 'ENABLE';
  const verb = originalName ? 'ALTER' : 'CREATE';
  // The server takes a name that differs in case alone for the same one, and refuses to rename an event to its own name.
  const rename =
    originalName && originalName.toLowerCase() !== definition.name.toLowerCase()
      ? `RENAME TO ${q(database)}.${q(definition.name)}`
      : '';

  return [
    `${verb} ${definerClause(opts.definer)}EVENT ${q(database)}.${q(originalName ?? definition.name)}`,
    `ON SCHEDULE ${schedule}`,
    completion,
    rename,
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
        SQL_MODE as sql_mode,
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
      sql_mode: string | null;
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
      sqlMode: r.sql_mode ?? undefined,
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
      sqlMode: found?.sqlMode,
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
    definition: EventDefinition,
    originalName?: string
  ): Promise<void> {
    const prior = originalName
      ? await readObjectSessionSettings(this, 'EVENT', database, originalName)
      : null;
    const settings = effectiveSettings(
      {
        timeZone: definition.timezone,
        definer: definition.definer,
        sqlMode: definition.sqlMode
      },
      prior
    );
    const sql = buildEventSql(n => this.quoteIdentifier(n), database, definition, {
      definer: settings.definer,
      sqlMode: settings.sqlMode,
      // An event that ran for the last time is gone, and saving it makes it again.
      originalName: prior ? originalName : undefined
    });
    await this.runOnOwnConnection([...objectSettings(settings, sql), sql], database);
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
