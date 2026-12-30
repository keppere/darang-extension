// ──────────────────────────────────────────────
// D1Adapter — Trigger management.
// ──────────────────────────────────────────────

import type { TriggerInfo, TriggerDefinition } from '@shared/types/query.types';
import type { D1Adapter } from './D1Adapter';
import {
  parseCreateTriggerPrefix,
  resolveTriggerDdl,
  extractTriggerActionBody
} from '@ext/dialect-sqlite/shared/family/sqliteDdlParsing';

const q = (n: string) => `"${n.replace(/"/g, '""')}"`;

export interface D1AdapterTriggerMixin {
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
}

export const d1AdapterTriggerMixin: D1AdapterTriggerMixin = {
  async getTriggers(this: D1Adapter, database: string, _schema?: string): Promise<TriggerInfo[]> {
    const [result] = await this.execute(
      database,
      `SELECT name, tbl_name AS tableName, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name`
    );
    const rows = (result?.results ?? []) as { name: string; tableName: string; sql: string }[];

    return rows.map(r => {
      const { timing, event } = parseCreateTriggerPrefix(r.sql);
      return { name: r.name, table: r.tableName, event, timing };
    });
  },

  async getTrigger(
    this: D1Adapter,
    database: string,
    triggerName: string,
    _schema?: string
  ): Promise<TriggerDefinition> {
    const [result] = await this.execute(
      database,
      `SELECT name, tbl_name AS tableName, sql FROM sqlite_master WHERE type = 'trigger' AND name = ?`,
      [triggerName]
    );
    const row = result?.results?.[0] as
      { name: string; tableName: string; sql: string } | undefined;

    if (!row) throw new Error(`Trigger "${triggerName}" not found`);
    const { timing, event, updateOfColumns, whenCondition } = parseCreateTriggerPrefix(row.sql);
    return {
      name: row.name,
      table: row.tableName,
      event,
      timing,
      updateOfColumns,
      condition: whenCondition,
      // Action body only — editor re-applies the declaration; `resolveTriggerDdl` rebuilds.
      body: extractTriggerActionBody(row.sql ?? ''),
      rawSql: row.sql ?? undefined
    };
  },

  async createTrigger(
    this: D1Adapter,
    database: string,
    definition: TriggerDefinition,
    _schema?: string
  ): Promise<void> {
    await this.execute(database, resolveTriggerDdl(definition));
  },

  async dropTrigger(
    this: D1Adapter,
    database: string,
    triggerName: string,
    _schema?: string
  ): Promise<void> {
    await this.execute(database, `DROP TRIGGER IF EXISTS ${q(triggerName)}`);
  },

  async updateTrigger(
    this: D1Adapter,
    database: string,
    oldName: string,
    definition: TriggerDefinition,
    _schema?: string
  ): Promise<void> {
    await this.executeAtomically(database, [
      { sql: `DROP TRIGGER IF EXISTS ${q(oldName)}` },
      { sql: resolveTriggerDdl(definition) }
    ]);
  }
};
