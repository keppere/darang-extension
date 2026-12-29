// ──────────────────────────────────────────────
// MySQLAdapter — Trigger management.
// ──────────────────────────────────────────────

import type { TriggerInfo, TriggerDefinition } from '@shared/types/query.types';
import type { MySQLAdapter } from './MySQLAdapter';
import {
  maskMysqlComments,
  maskMysqlNonCode,
  readMysqlDefinerPart,
  readMysqlIdent,
  readQualifiedMysqlIdent,
  skipWhitespace
} from '@ext/dialect-mysql/shared/mysqlIdent';
import { definerClause, saveMysqlObjectSafely, type MysqlCreateVerb } from './mysqlObjectSave';

export interface MySQLAdapterTriggerMixin {
  getTriggers(database: string): Promise<TriggerInfo[]>;
  getTrigger(database: string, triggerName: string): Promise<TriggerDefinition>;
  createTrigger(database: string, definition: TriggerDefinition): Promise<void>;
  dropTrigger(database: string, triggerName: string): Promise<void>;
  updateTrigger(database: string, oldName: string, definition: TriggerDefinition): Promise<void>;
}

interface ParsedTriggerHeader {
  timing?: TriggerDefinition['timing'];
  event?: TriggerDefinition['event'];
  table: string;
  orderType?: 'FOLLOWS' | 'PRECEDES';
  orderAnchor?: string;
  body: string;
  /** Where the body starts, if the statement could be read that far. */
  bodyStart?: number;
}

/**
 * Parses a `SHOW CREATE TRIGGER` statement using quote-aware identifier reading so backticks,
 * double quotes (ANSI_QUOTES), bare names and spaces inside names or DEFINER all survive.
 */
function parseTriggerStatement(raw: string): ParsedTriggerHeader {
  const masked = maskMysqlNonCode(raw);
  const code = maskMysqlComments(raw);
  const createMatch = /\bCREATE\b(?:\s+OR\s+REPLACE)?/i.exec(masked);
  if (!createMatch) return { table: '', body: raw };

  let i = skipWhitespace(masked, createMatch.index + createMatch[0].length);
  const definerKw = /^DEFINER\s*=\s*/i.exec(masked.slice(i));
  if (definerKw) {
    i += definerKw[0].length;
    const curUser = /^CURRENT_USER(?:\s*\(\s*\))?/i.exec(masked.slice(i));
    if (curUser) {
      i += curUser[0].length;
    } else {
      const user = readMysqlDefinerPart(code, i);
      if (!user) return { table: '', body: raw };
      i = skipWhitespace(masked, user.end);
      if (masked[i] === '@') {
        const host = readMysqlDefinerPart(code, i + 1);
        if (!host) return { table: '', body: raw };
        i = host.end;
      }
    }
    i = skipWhitespace(masked, i);
  }

  const triggerKw = /^TRIGGER\b/i.exec(masked.slice(i));
  if (!triggerKw) return { table: '', body: raw };
  i += triggerKw[0].length;

  const triggerIdent = readQualifiedMysqlIdent(code, i);
  if (!triggerIdent) return { table: '', body: raw };
  i = skipWhitespace(masked, triggerIdent.end);

  const timingEvent = /^(BEFORE|AFTER)\s+(INSERT|UPDATE|DELETE)\s+ON\b/i.exec(masked.slice(i));
  if (!timingEvent) return { table: '', body: raw };
  const timing = timingEvent[1].toUpperCase() as TriggerDefinition['timing'];
  const event = timingEvent[2].toUpperCase() as TriggerDefinition['event'];
  i += timingEvent[0].length;

  const tableIdent = readQualifiedMysqlIdent(code, i);
  if (!tableIdent) return { timing, event, table: '', body: raw };
  i = skipWhitespace(masked, tableIdent.end);

  const forEach = /^FOR\s+EACH\s+ROW\b/i.exec(masked.slice(i));
  if (!forEach) return { timing, event, table: tableIdent.name, body: raw };
  // A comment in front of the body belongs to it.
  let bodyStart = i + forEach[0].length;
  i = skipWhitespace(masked, bodyStart);

  let orderType: 'FOLLOWS' | 'PRECEDES' | undefined;
  let orderAnchor: string | undefined;
  const orderKw = /^(FOLLOWS|PRECEDES)\b/i.exec(masked.slice(i));
  if (orderKw) {
    orderType = orderKw[1].toUpperCase() as 'FOLLOWS' | 'PRECEDES';
    const anchor = readMysqlIdent(code, i + orderKw[0].length);
    if (anchor) {
      orderAnchor = anchor.name;
      bodyStart = anchor.end;
    }
  }

  return {
    timing,
    event,
    table: tableIdent.name,
    orderType,
    orderAnchor,
    body: raw.slice(bodyStart).trim(),
    bodyStart
  };
}

/** The clauses that keep a trigger in front of the one that now follows it; none for the last, which is where a new one goes. */
function placeClauses(
  q: (n: string) => string,
  triggers: readonly TriggerInfo[],
  old: TriggerInfo | undefined,
  definition: TriggerDefinition
): { save: string; restore: string } {
  if (!old) return { save: orderClause(q, definition), restore: '' };
  const next = triggers
    .filter(
      t =>
        t.table === old.table &&
        t.timing === old.timing &&
        t.event === old.event &&
        (t.actionOrder ?? 0) > (old.actionOrder ?? 0)
    )
    .sort((a, b) => (a.actionOrder ?? 0) - (b.actionOrder ?? 0))[0];
  const restore = next ? ` PRECEDES ${q(next.name)}` : '';
  const isWhereItWas =
    definition.table === old.table &&
    definition.timing === old.timing &&
    definition.event === old.event;
  return { save: orderClause(q, definition) || (isWhereItWas ? restore : ''), restore };
}

const orderClause = (q: (n: string) => string, definition: TriggerDefinition): string =>
  definition.orderType && definition.orderType !== 'DEFAULT' && definition.orderAnchor
    ? ` ${definition.orderType} ${q(definition.orderAnchor)}`
    : '';

function buildCreateTriggerSql(
  verb: MysqlCreateVerb,
  q: (n: string) => string,
  database: string,
  triggerName: string,
  definition: TriggerDefinition,
  place: string,
  definer?: string
): string {
  return `${verb} ${definerClause(definer)}TRIGGER ${q(database)}.${q(triggerName)} ${definition.timing} ${definition.event} ON ${q(database)}.${q(definition.table)} FOR EACH ROW${place} ${definition.body}`;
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
    const parsed = parseTriggerStatement(raw);

    // Fetch from information_schema for reliability
    const info = await this.getTriggers(database);
    const found = info.find(t => t.name === triggerName);

    return {
      name: triggerName,
      event: (found?.event || parsed.event || 'INSERT') as TriggerDefinition['event'],
      timing: (found?.timing || parsed.timing || 'BEFORE') as TriggerDefinition['timing'],
      table: found?.table || parsed.table,
      body: parsed.body,
      definer: found?.definer,
      created: found?.created,
      actionOrder: found?.actionOrder,
      sqlMode: found?.sqlMode,
      orderType: parsed.orderType || 'DEFAULT',
      orderAnchor: parsed.orderAnchor || undefined
    };
  },

  async createTrigger(
    this: MySQLAdapter,
    database: string,
    definition: TriggerDefinition
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    await saveMysqlObjectSafely(this, {
      kind: 'TRIGGER',
      database,
      newName: definition.name,
      overrideSettings: { definer: definition.definer, sqlMode: definition.sqlMode },
      buildSql: (name, verb, { definer }) =>
        buildCreateTriggerSql(
          verb,
          q,
          database,
          name,
          definition,
          orderClause(q, definition),
          definer
        )
    });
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
    const triggers = await this.getTriggers(database);
    const old = triggers.find(t => t.name === oldName);
    const place = placeClauses(q, triggers, old, definition);
    await saveMysqlObjectSafely(this, {
      kind: 'TRIGGER',
      database,
      originalName: oldName,
      newName: definition.name,
      overrideSettings: { definer: definition.definer },
      buildSql: (name, verb, { definer }) =>
        buildCreateTriggerSql(verb, q, database, name, definition, place.save, definer),
      // The names of triggers can differ in case alone, and then it would be a second one.
      isReplaceable: old?.table === definition.table && oldName === definition.name,
      completeRestoreSql: priorDdl => {
        const { bodyStart } = parseTriggerStatement(priorDdl);
        return bodyStart === undefined
          ? priorDdl
          : `${priorDdl.slice(0, bodyStart)}${place.restore}${priorDdl.slice(bodyStart)}`;
      }
    });
  }
};
