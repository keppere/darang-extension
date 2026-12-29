// ──────────────────────────────────────────────
// MSSQLAdapter — Trigger management: getTriggers, getTrigger, createTrigger, dropTrigger, updateTrigger.
// ──────────────────────────────────────────────

import type { TriggerInfo, TriggerDefinition } from '@shared/types/query.types';
import type { MSSQLAdapter } from './MSSQLAdapter';
import { resolvePhysicalDatabase, resolveSchema } from './MSSQLAdapter.schema';
import { bracketed, renameObjectSql } from '@ext/dialect-mssql/shared/mssqlDdl';
import { readModule, type StoredModule } from '@ext/dialect-mssql/shared/mssqlModule';
import { runAtomically } from './mssqlTransaction';
import { wallClockToIso } from './mssqlValues';

export interface MSSQLAdapterTriggerMixin {
  getTriggers(database: string, schema?: string): Promise<TriggerInfo[]>;
  getTrigger(database: string, triggerName: string, schema?: string): Promise<TriggerDefinition>;
  createTrigger(database: string, definition: TriggerDefinition, schema?: string): Promise<void>;
  dropTrigger(database: string, triggerName: string, schema?: string): Promise<void>;
  updateTrigger(
    database: string,
    oldName: string,
    definition: TriggerDefinition,
    schema?: string
  ): Promise<void>;
  setTriggerEnabled(
    database: string,
    triggerName: string,
    enabled: boolean,
    schema?: string
  ): Promise<void>;
  enableTrigger?(
    database: string,
    triggerName: string,
    table: string,
    schema?: string
  ): Promise<void>;
  disableTrigger?(
    database: string,
    triggerName: string,
    table: string,
    schema?: string
  ): Promise<void>;
}

/** The statements of a stored trigger, without the `BEGIN … END` around them. */
export function extractTriggerBody(raw: string): string {
  const body = readModule(raw, 'trigger').body.replace(/;+$/, '').trim();
  return /^BEGIN\s+([\s\S]*?)\s+END$/i.exec(body)?.[1].trim() ?? body;
}

function triggerSql(definition: TriggerDefinition, schema: string, stored?: StoredModule): string {
  const events =
    definition.events && definition.events.length > 0
      ? sortEvents(definition.events)
      : [definition.event];
  const timing = definition.timing === 'INSTEAD OF' ? 'INSTEAD OF' : 'AFTER';
  const options = stored?.options.length ? `WITH ${stored.options.join(', ')}\n` : '';
  const replication = stored?.isNotForReplication ? '\nNOT FOR REPLICATION' : '';
  const name = `${bracketed(schema)}.${bracketed(definition.name)}`;
  const table = `${bracketed(schema)}.${bracketed(definition.table)}`;
  return `${stored?.before ?? ''}CREATE OR ALTER TRIGGER ${name}\nON ${table}\n${options}${timing} ${events.join(', ')}${replication}\nAS\n${wrapTriggerBody(definition.body)};`;
}

function wrapTriggerBody(body: string): string {
  const trimmed = body.trim().replace(/;+$/, '');
  if (/^BEGIN\b[\s\S]*\bEND$/i.test(trimmed)) {
    return trimmed;
  }
  return `BEGIN\n  ${trimmed}\nEND`;
}

function sortEvents(
  events: Array<'INSERT' | 'UPDATE' | 'DELETE'>
): Array<'INSERT' | 'UPDATE' | 'DELETE'> {
  const order: Record<string, number> = { INSERT: 1, UPDATE: 2, DELETE: 3 };
  return [...new Set(events)].sort((a, b) => (order[a] ?? 99) - (order[b] ?? 99));
}

export const mssqlAdapterTriggerMixin: MSSQLAdapterTriggerMixin = {
  async getTriggers(this: MSSQLAdapter, database: string, schema?: string): Promise<TriggerInfo[]> {
    const targetDb = resolvePhysicalDatabase(database);
    const targetSchema = resolveSchema(database, schema);

    const sql = `
      SELECT
        t.name AS trigger_name,
        o.name AS table_name,
        t.is_instead_of_trigger,
        te.type_desc AS event_type,
        t.is_disabled,
        t.create_date
      FROM sys.triggers t
      JOIN sys.objects o ON o.object_id = t.parent_id
      JOIN sys.schemas s ON s.schema_id = o.schema_id
      JOIN sys.trigger_events te ON te.object_id = t.object_id
      WHERE t.parent_class = 1
        AND s.name = @__p1
      ORDER BY t.name, te.type_desc;
    `;

    const res = await this.query<{
      trigger_name: string;
      table_name: string;
      is_instead_of_trigger: boolean | number;
      event_type: 'INSERT' | 'UPDATE' | 'DELETE';
      is_disabled: boolean | number;
      create_date: Date | string | null;
    }>(sql, [targetSchema], targetDb);

    const triggerMap = new Map<
      string,
      {
        name: string;
        table: string;
        isInsteadOf: boolean;
        events: Array<'INSERT' | 'UPDATE' | 'DELETE'>;
        isDisabled: boolean;
        created?: string;
      }
    >();

    for (const r of res.rows) {
      let entry = triggerMap.get(r.trigger_name);
      if (!entry) {
        entry = {
          name: r.trigger_name,
          table: r.table_name,
          isInsteadOf: Boolean(r.is_instead_of_trigger),
          events: [],
          isDisabled: Boolean(r.is_disabled),
          created: r.create_date ? wallClockToIso(r.create_date) : undefined
        };
        triggerMap.set(r.trigger_name, entry);
      }
      if (r.event_type) {
        entry.events.push(r.event_type);
      }
    }

    const triggers: TriggerInfo[] = [];
    for (const entry of triggerMap.values()) {
      const sortedEvents = sortEvents(entry.events);
      triggers.push({
        name: entry.name,
        event: sortedEvents[0] || 'INSERT',
        events: sortedEvents,
        timing: entry.isInsteadOf ? 'INSTEAD OF' : 'AFTER',
        table: entry.table,
        isDisabled: entry.isDisabled,
        created: entry.created
      });
    }

    return triggers;
  },

  async getTrigger(
    this: MSSQLAdapter,
    database: string,
    triggerName: string,
    schema?: string
  ): Promise<TriggerDefinition> {
    const targetDb = resolvePhysicalDatabase(database);
    const targetSchema = resolveSchema(database, schema);

    const sql = `
      SELECT
        t.name AS trigger_name,
        o.name AS table_name,
        t.is_instead_of_trigger,
        te.type_desc AS event_type,
        t.is_disabled,
        m.definition,
        t.create_date
      FROM sys.triggers t
      JOIN sys.objects o ON o.object_id = t.parent_id
      JOIN sys.schemas s ON s.schema_id = o.schema_id
      LEFT JOIN sys.sql_modules m ON m.object_id = t.object_id
      LEFT JOIN sys.trigger_events te ON te.object_id = t.object_id
      WHERE t.parent_class = 1
        AND t.name = @__p1
        AND s.name = @__p2
      ORDER BY te.type_desc;
    `;

    const res = await this.query<{
      trigger_name: string;
      table_name: string;
      is_instead_of_trigger: boolean | number;
      event_type: 'INSERT' | 'UPDATE' | 'DELETE';
      is_disabled: boolean | number;
      definition: string | null;
      create_date: Date | string | null;
    }>(sql, [triggerName, targetSchema], targetDb);

    if (res.rows.length === 0) {
      throw new Error(`Trigger "${triggerName}" not found`);
    }

    const first = res.rows[0];
    if (first.definition === null || first.definition === undefined) {
      throw new Error(`Trigger "${triggerName}" definition is encrypted and unavailable.`);
    }

    const events: Array<'INSERT' | 'UPDATE' | 'DELETE'> = [];
    for (const r of res.rows) {
      if (r.event_type) events.push(r.event_type);
    }
    const sortedEvents = sortEvents(events);
    const body = extractTriggerBody(first.definition);

    return {
      name: triggerName,
      event: sortedEvents[0] || 'INSERT',
      events: sortedEvents,
      timing: first.is_instead_of_trigger ? 'INSTEAD OF' : 'AFTER',
      table: first.table_name,
      body,
      isDisabled: Boolean(first.is_disabled),
      created: first.create_date ? wallClockToIso(first.create_date) : undefined
    };
  },

  async createTrigger(
    this: MSSQLAdapter,
    database: string,
    definition: TriggerDefinition,
    schema?: string
  ): Promise<void> {
    const sql = triggerSql(definition, resolveSchema(database, schema));
    await this.query(sql, [], resolvePhysicalDatabase(database));
  },

  async dropTrigger(
    this: MSSQLAdapter,
    database: string,
    triggerName: string,
    schema?: string
  ): Promise<void> {
    const targetDb = resolvePhysicalDatabase(database);
    const targetSchema = resolveSchema(database, schema);
    const q = (n: string) => this.quoteIdentifier(n);

    await this.query(`DROP TRIGGER ${q(targetSchema)}.${q(triggerName)};`, [], targetDb);
  },

  async updateTrigger(
    this: MSSQLAdapter,
    database: string,
    oldName: string,
    definition: TriggerDefinition,
    schema?: string
  ): Promise<void> {
    const targetDb = resolvePhysicalDatabase(database);
    const targetSchema = resolveSchema(database, schema);
    const found = await this.query<{ definition: string | null; is_disabled: boolean }>(
      `SELECT m.definition, t.is_disabled
         FROM sys.triggers t
         JOIN sys.sql_modules m ON m.object_id = t.object_id
        WHERE t.object_id = OBJECT_ID(@__p1);`,
      [`${bracketed(targetSchema)}.${bracketed(oldName)}`],
      targetDb
    );
    const row = found.rows[0];
    if (!row?.definition) {
      throw new Error(`Trigger "${oldName}" not found, or its definition is encrypted.`);
    }
    const stored = readModule(row.definition, 'trigger');
    await runAtomically(this, targetDb, async () => {
      if (oldName !== definition.name) {
        await this.query(renameObjectSql(targetSchema, oldName, definition.name), [], targetDb);
      }
      await this.query(triggerSql(definition, targetSchema, stored), [], targetDb);
      // The server enables a trigger that is altered.
      if (row.is_disabled) {
        await this.setTriggerEnabled(database, definition.name, false, schema);
      }
    });
  },

  /** ENABLE / DISABLE TRIGGER for a DML trigger, found by name in `schema` (its table is looked up). */
  async setTriggerEnabled(
    this: MSSQLAdapter,
    database: string,
    triggerName: string,
    enabled: boolean,
    schema?: string
  ): Promise<void> {
    const targetDb = resolvePhysicalDatabase(database);
    const targetSchema = resolveSchema(database, schema);
    const q = (n: string) => this.quoteIdentifier(n);
    const found = await this.query<{ table_name: string; table_schema: string }>(
      `SELECT o.name AS table_name, SCHEMA_NAME(o.schema_id) AS table_schema
         FROM sys.triggers t
         JOIN sys.objects o ON o.object_id = t.parent_id
        WHERE t.parent_class = 1 AND t.name = @__p1 AND SCHEMA_NAME(o.schema_id) = @__p2;`,
      [triggerName, targetSchema],
      targetDb
    );
    const row = found.rows[0];
    if (!row) throw new Error(`Trigger "${triggerName}" not found in ${targetSchema}`);
    await this.query(
      `${enabled ? 'ENABLE' : 'DISABLE'} TRIGGER ${q(targetSchema)}.${q(triggerName)} ON ${q(row.table_schema)}.${q(row.table_name)};`,
      [],
      targetDb
    );
  },

  async enableTrigger(
    this: MSSQLAdapter,
    database: string,
    triggerName: string,
    table: string,
    schema?: string
  ): Promise<void> {
    const targetDb = resolvePhysicalDatabase(database);
    const targetSchema = resolveSchema(database, schema);
    const q = (n: string) => this.quoteIdentifier(n);
    await this.query(
      `ENABLE TRIGGER ${q(triggerName)} ON ${q(targetSchema)}.${q(table)};`,
      [],
      targetDb
    );
  },

  async disableTrigger(
    this: MSSQLAdapter,
    database: string,
    triggerName: string,
    table: string,
    schema?: string
  ): Promise<void> {
    const targetDb = resolvePhysicalDatabase(database);
    const targetSchema = resolveSchema(database, schema);
    const q = (n: string) => this.quoteIdentifier(n);
    await this.query(
      `DISABLE TRIGGER ${q(triggerName)} ON ${q(targetSchema)}.${q(table)};`,
      [],
      targetDb
    );
  }
};
