// ──────────────────────────────────────────────
// MySQLAdapter — Trigger management.
// ──────────────────────────────────────────────

import type { TriggerInfo, TriggerDefinition } from '@shared/types/query.types';
import type { MySQLAdapter } from './MySQLAdapter';
import { formatMysqlDefiner } from '@ext/dialect-mysql/shared/mysqlDump';

export interface MySQLAdapterTriggerMixin {
  getTriggers(database: string): Promise<TriggerInfo[]>;
  getTrigger(database: string, triggerName: string): Promise<TriggerDefinition>;
  createTrigger(database: string, definition: TriggerDefinition): Promise<void>;
  dropTrigger(database: string, triggerName: string): Promise<void>;
  updateTrigger(database: string, oldName: string, definition: TriggerDefinition): Promise<void>;
}

export const mysqlAdapterTriggerMixin: MySQLAdapterTriggerMixin = {
  async getTriggers(this: MySQLAdapter, database: string): Promise<TriggerInfo[]> {
    const sql = `
      SELECT
        TRIGGER_NAME as name,
        EVENT_MANIPULATION as event,
        ACTION_TIMING as timing,
        EVENT_OBJECT_TABLE as \`table\`,
        DEFINER as definer,
        CREATED as created,
        ACTION_ORDER as actionOrder,
        SQL_MODE as sqlMode
      FROM information_schema.TRIGGERS
      WHERE TRIGGER_SCHEMA = ?
      ORDER BY TRIGGER_NAME
    `;
    const result = await this.query<{
      name: string;
      event: string;
      timing: string;
      table: string;
      definer: string | null;
      created: string | Date | null;
      actionOrder: number | null;
      sqlMode: string | null;
    }>(sql, [database]);

    const formatDate = (val: string | Date | null) => {
      if (!val) return undefined;
      if (val instanceof Date) return val.toISOString();
      return String(val);
    };

    return result.rows.map(r => ({
      name: r.name,
      event: r.event as TriggerInfo['event'],
      timing: r.timing as TriggerInfo['timing'],
      table: r.table,
      definer: r.definer || undefined,
      created: formatDate(r.created),
      actionOrder:
        r.actionOrder !== null && r.actionOrder !== undefined ? Number(r.actionOrder) : undefined,
      sqlMode: r.sqlMode || undefined
    }));
  },

  async getTrigger(
    this: MySQLAdapter,
    database: string,
    triggerName: string
  ): Promise<TriggerDefinition> {
    const q = (n: string) => this.quoteIdentifier(n);
    const result = await this.query<{
      'SQL Original Statement': string;
      event_object_table: string;
    }>(`SHOW CREATE TRIGGER ${q(database)}.${q(triggerName)}`);
    const raw = result.rows[0]?.['SQL Original Statement'] || '';

    // Parse: CREATE DEFINER=... TRIGGER name BEFORE/AFTER INSERT/UPDATE/DELETE ON table FOR EACH ROW body
    const headerMatch = raw.match(
      /CREATE(?:\s+OR\s+REPLACE)?(?:\s+DEFINER\s*=\s*\S+)?\s+TRIGGER\s+\S+\s+(BEFORE|AFTER)\s+(INSERT|UPDATE|DELETE)\s+ON\s+\S+\.?\S+\s+FOR EACH ROW\s*/i
    );

    // Check if there is an ordering FOLLOWS or PRECEDES suffix
    const orderMatch = raw.match(/FOR EACH ROW\s+(FOLLOWS|PRECEDES)\s+([`\w]+)/i);
    const orderType = orderMatch?.[1]?.toUpperCase() as 'FOLLOWS' | 'PRECEDES' | undefined;
    const orderAnchor = orderMatch?.[2]?.replace(/`/g, '');

    let bodyOffset = 0;
    if (headerMatch) {
      bodyOffset = raw.indexOf(headerMatch[0]) + headerMatch[0].length;
      if (orderMatch) {
        bodyOffset = raw.indexOf(orderMatch[0]) + orderMatch[0].length;
      }
    }
    const body = headerMatch ? raw.slice(bodyOffset).trim() : raw;

    const timingMatch = raw.match(/\b(BEFORE|AFTER)\b/i);
    const eventMatch = raw.match(/\b(INSERT|UPDATE|DELETE)\b/i);
    const tableMatch = raw.match(/ON\s+(?:\S+\.)?([\w`]+)\s+FOR EACH ROW/i);
    const tableRaw = tableMatch?.[1]?.replace(/`/g, '') || '';

    // Fetch from information_schema for reliability
    const info = await this.getTriggers(database);
    const found = info.find(t => t.name === triggerName);

    return {
      name: triggerName,
      event: (found?.event ||
        eventMatch?.[1]?.toUpperCase() ||
        'INSERT') as TriggerDefinition['event'],
      timing: (found?.timing ||
        timingMatch?.[1]?.toUpperCase() ||
        'BEFORE') as TriggerDefinition['timing'],
      table: found?.table || tableRaw,
      body,
      definer: found?.definer,
      created: found?.created,
      actionOrder: found?.actionOrder,
      sqlMode: found?.sqlMode,
      orderType: orderType || 'DEFAULT',
      orderAnchor: orderAnchor || undefined
    };
  },

  async createTrigger(
    this: MySQLAdapter,
    database: string,
    definition: TriggerDefinition
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    // Drop existing trigger with same name if it exists (MySQL doesn't have CREATE OR REPLACE TRIGGER)
    try {
      await this.dropTrigger(database, definition.name);
    } catch {
      /* ignore if not exists */
    }

    const definerPart = definition.definer
      ? `DEFINER = ${formatMysqlDefiner(definition.definer)} `
      : '';
    const orderPart =
      definition.orderType && definition.orderType !== 'DEFAULT' && definition.orderAnchor
        ? ` ${definition.orderType} ${q(definition.orderAnchor)}`
        : '';

    const sql = `CREATE ${definerPart}TRIGGER ${q(database)}.${q(definition.name)} ${definition.timing} ${definition.event} ON ${q(database)}.${q(definition.table)} FOR EACH ROW${orderPart} ${definition.body}`;
    // Use queryCompound because the trigger body may contain semicolons (BEGIN...END)
    await this.queryCompound(sql, database);
  },

  async dropTrigger(this: MySQLAdapter, database: string, triggerName: string): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    await this.query(`DROP TRIGGER IF EXISTS ${q(database)}.${q(triggerName)}`);
  },

  async updateTrigger(
    this: MySQLAdapter,
    database: string,
    oldName: string,
    definition: TriggerDefinition
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    const tempName = `${definition.name.substring(0, 50)}_drg_tmp`;

    // Ensure we drop any stale temp trigger first
    try {
      await this.query(`DROP TRIGGER IF EXISTS ${q(database)}.${q(tempName)}`);
    } catch {
      /* ignore */
    }

    const definerPart = definition.definer
      ? `DEFINER = ${formatMysqlDefiner(definition.definer)} `
      : '';
    const orderPart =
      definition.orderType && definition.orderType !== 'DEFAULT' && definition.orderAnchor
        ? ` ${definition.orderType} ${q(definition.orderAnchor)}`
        : '';

    // 1. Attempt to create the temporary trigger to validate the body/definition
    try {
      const sql = `CREATE ${definerPart}TRIGGER ${q(database)}.${q(tempName)} ${definition.timing} ${definition.event} ON ${q(database)}.${q(definition.table)} FOR EACH ROW${orderPart} ${definition.body}`;
      // Use queryCompound because the trigger body may contain semicolons (BEGIN...END)
      await this.queryCompound(sql, database);
    } catch (err) {
      // Creation failed! Propagate the error and keep the original trigger intact
      throw err;
    }

    // 2. Temp trigger succeeded. Clean up temp trigger, drop the original trigger, and create the final trigger
    try {
      await this.query(`DROP TRIGGER IF EXISTS ${q(database)}.${q(tempName)}`);
    } catch {
      /* ignore */
    }

    await this.dropTrigger(database, oldName);

    const sql = `CREATE ${definerPart}TRIGGER ${q(database)}.${q(definition.name)} ${definition.timing} ${definition.event} ON ${q(database)}.${q(definition.table)} FOR EACH ROW${orderPart} ${definition.body}`;
    await this.queryCompound(sql, database);
  }
};
