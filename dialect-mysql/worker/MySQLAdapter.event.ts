// ──────────────────────────────────────────────
// MySQLAdapter — Scheduled event management.
// ──────────────────────────────────────────────

import type { EventInfo, EventDefinition } from '@shared/types/query.types';
import type { MySQLAdapter } from './MySQLAdapter';
import { formatMysqlDefiner } from '@ext/dialect-mysql/shared/mysqlDump';

export interface MySQLAdapterEventMixin {
  getEvents(database: string): Promise<EventInfo[]>;
  getEvent(database: string, eventName: string): Promise<EventDefinition>;
  createEvent(database: string, definition: EventDefinition): Promise<void>;
  dropEvent(database: string, eventName: string): Promise<void>;
  getEventSchedulerStatus(): Promise<'ON' | 'OFF' | 'DISABLED'>;
  setEventSchedulerStatus(status: 'ON' | 'OFF'): Promise<void>;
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

    // Extract body between DO keyword and end
    const doMatch = raw.match(/\bDO\b\s*/i);
    const body = doMatch ? raw.slice(raw.indexOf(doMatch[0]) + doMatch[0].length).trim() : raw;

    const info = await this.getEvents(database);
    const found = info.find(e => e.name === eventName);

    const completionMatch = raw.match(/ON COMPLETION\s+(NOT PRESERVE|PRESERVE)/i);
    const commentMatch = raw.match(/COMMENT\s+'((?:[^']|'')*)'/i);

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
      // information_schema holds the exact text; the SHOW CREATE EVENT match is still SQL-escaped ('' and \\\\)
      comment:
        found?.comment ??
        (commentMatch?.[1]
          ? commentMatch[1].replace(/''/g, "'").replace(/\\(.)/g, '$1')
          : undefined),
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
    // Drop existing event if it exists
    try {
      await this.dropEvent(database, definition.name);
    } catch {
      /* ignore */
    }

    let schedule: string;
    if (definition.type === 'ONE TIME' && definition.execute_at) {
      schedule = `AT '${definition.execute_at}'`;
    } else if (
      definition.type === 'RECURRING' &&
      definition.interval_value &&
      definition.interval_field
    ) {
      schedule = `EVERY ${definition.interval_value} ${definition.interval_field}`;
      if (definition.starts) {
        schedule += ` STARTS '${definition.starts}'`;
      }
      if (definition.ends) {
        schedule += ` ENDS '${definition.ends}'`;
      }
    } else {
      throw new Error('Invalid event schedule: missing execute_at or interval');
    }

    const completion = definition.onCompletion ? `ON COMPLETION ${definition.onCompletion}` : '';
    const comment = definition.comment
      ? `COMMENT '${definition.comment.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`
      : '';
    const status = definition.status || 'ENABLE';
    const definerPart = definition.definer
      ? `DEFINER = ${formatMysqlDefiner(definition.definer)}`
      : '';

    const createStmt = definerPart
      ? `CREATE ${definerPart} EVENT ${q(database)}.${q(definition.name)}`
      : `CREATE EVENT ${q(database)}.${q(definition.name)}`;

    const parts = [
      createStmt,
      `ON SCHEDULE ${schedule}`,
      completion,
      status, // ENABLE|DISABLE|DISABLE ON SLAVE must come before COMMENT in MySQL syntax
      comment,
      `DO ${definition.body}`
    ].filter(Boolean);

    // The statement runs on queryCompound's own short-lived connection, so a `SET time_zone` issued on the
    // pooled/pinned connection never reaches it and the event was created in the SYSTEM zone (the schedule is a
    // wall-clock time in the event's zone). Put the SET in the same multi-statement call; the connection is
    // discarded afterwards, so nothing needs restoring.
    const tz = definition.timezone
      ? `SET time_zone = '${definition.timezone.replace(/\\/g, '\\\\').replace(/'/g, "''")}'; `
      : '';
    // queryCompound because the event body may contain semicolons (BEGIN...END)
    await this.queryCompound(tz + parts.join(' '), database);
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
