// ──────────────────────────────────────────────
// SQLiteAdapter — Trigger management.
// ──────────────────────────────────────────────

import type { TriggerInfo, TriggerDefinition } from '@shared/types/query.types';
import type { SQLiteAdapter } from './SQLiteAdapter';
import {
  parseCreateTriggerPrefix,
  resolveTriggerDdl,
  extractTriggerActionBody
} from '@ext/dialect-sqlite/shared/family/sqliteDdlParsing';
import { inSchema } from '@ext/dialect-sqlite/shared/family/sqliteObjectDdl';

export interface SQLiteAdapterTriggerMixin {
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

export const sqliteAdapterTriggerMixin: SQLiteAdapterTriggerMixin = {
  async getTriggers(
    this: SQLiteAdapter,
    database: string,
    _schema?: string
  ): Promise<TriggerInfo[]> {
    const db = this.requireDb();
    const master = this.qualify(database, 'sqlite_master');
    const rows = db
      .prepare(
        `SELECT name, tbl_name AS tableName, sql FROM ${master} WHERE type = 'trigger' ORDER BY name`
      )
      .all() as { name: string; tableName: string; sql: string }[];

    return rows.map(r => {
      const { timing, event } = parseCreateTriggerPrefix(r.sql);
      return { name: r.name, table: r.tableName, event, timing };
    });
  },

  async getTrigger(
    this: SQLiteAdapter,
    database: string,
    triggerName: string,
    _schema?: string
  ): Promise<TriggerDefinition> {
    const db = this.requireDb();
    const master = this.qualify(database, 'sqlite_master');
    const row = db
      .prepare(
        `SELECT name, tbl_name AS tableName, sql FROM ${master} WHERE type = 'trigger' AND name = ?`
      )
      .get(triggerName) as { name: string; tableName: string; sql: string } | undefined;

    if (!row) throw new Error(`Trigger "${triggerName}" not found`);
    const { timing, event, updateOfColumns, whenCondition } = parseCreateTriggerPrefix(row.sql);
    return {
      name: row.name,
      table: row.tableName,
      event,
      timing,
      updateOfColumns,
      condition: whenCondition,
      // Just the trigger action (`BEGIN…END`, or the single bare statement) — the editor
      // re-applies the timing/event/OF/WHEN declaration around it. `resolveTriggerDdl`
      // reconstructs the full `CREATE TRIGGER` on save.
      body: extractTriggerActionBody(row.sql ?? ''),
      rawSql: row.sql ?? undefined
    };
  },

  async createTrigger(
    this: SQLiteAdapter,
    database: string,
    definition: TriggerDefinition,
    _schema?: string
  ): Promise<void> {
    const create = inSchema(resolveTriggerDdl(definition), this.schemaFor(database));
    this.explainingLocks(() => this.requireDb().prepare(create).run());
  },

  async dropTrigger(
    this: SQLiteAdapter,
    database: string,
    triggerName: string,
    _schema?: string
  ): Promise<void> {
    const drop = `DROP TRIGGER IF EXISTS ${this.qualify(database, triggerName)}`;
    this.explainingLocks(() => this.requireDb().prepare(drop).run());
  },

  async updateTrigger(
    this: SQLiteAdapter,
    database: string,
    oldName: string,
    definition: TriggerDefinition,
    _schema?: string
  ): Promise<void> {
    const db = this.requireDb();
    // A refused trigger leaves the old one, also inside a transaction of the user, where this is a savepoint.
    const save = db.transaction(() => {
      db.prepare(`DROP TRIGGER IF EXISTS ${this.qualify(database, oldName)}`).run();
      db.prepare(inSchema(resolveTriggerDdl(definition), this.schemaFor(database))).run();
    });
    this.explainingLocks(save);
  }
};
