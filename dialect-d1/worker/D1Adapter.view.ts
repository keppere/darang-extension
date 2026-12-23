// ──────────────────────────────────────────────
// D1Adapter — View management.
// ──────────────────────────────────────────────

import type { ViewDefinition } from '@shared/types/query.types';
import type { D1Adapter } from './D1Adapter';

export interface D1AdapterViewMixin {
  getView(database: string, viewName: string, schema?: string): Promise<ViewDefinition>;
  createOrReplaceView(database: string, definition: ViewDefinition, schema?: string): Promise<void>;
  dropView(database: string, viewName: string, schema?: string): Promise<void>;
}

export const d1AdapterViewMixin: D1AdapterViewMixin = {
  async getView(
    this: D1Adapter,
    database: string,
    viewName: string,
    _schema?: string
  ): Promise<ViewDefinition> {
    const [result] = await this.execute(
      database,
      `SELECT name, sql FROM sqlite_master WHERE type = 'view' AND name = ?`,
      [viewName]
    );
    const row = result?.results?.[0] as { name: string; sql: string } | undefined;

    if (!row) throw new Error(`View "${viewName}" not found`);
    const raw = row.sql ?? '';
    const asIdx = raw.search(/\bAS\b/i);
    const body = asIdx !== -1 ? raw.slice(asIdx + 2).trim() : raw;
    return {
      name: row.name,
      body
    };
  },

  async createOrReplaceView(
    this: D1Adapter,
    database: string,
    definition: ViewDefinition,
    _schema?: string
  ): Promise<void> {
    // DROP + CREATE (SQLite/D1 has no CREATE OR REPLACE VIEW), atomically in one call.
    await this.execute(
      database,
      [
        `DROP VIEW IF EXISTS "${definition.name}"`,
        `CREATE VIEW "${definition.name}" AS ${definition.body}`
      ].join(';\n')
    );
  },

  async dropView(
    this: D1Adapter,
    database: string,
    viewName: string,
    _schema?: string
  ): Promise<void> {
    await this.execute(database, `DROP VIEW IF EXISTS "${viewName}"`);
  }
};
