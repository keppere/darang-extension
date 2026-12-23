// ──────────────────────────────────────────────
// SQLiteAdapter — View management.
// ──────────────────────────────────────────────

import type { ViewDefinition } from '@shared/types/query.types';
import type { SQLiteAdapter } from './SQLiteAdapter';

export interface SQLiteAdapterViewMixin {
  getView(database: string, viewName: string, schema?: string): Promise<ViewDefinition>;
  createOrReplaceView(database: string, definition: ViewDefinition, schema?: string): Promise<void>;
  dropView(database: string, viewName: string, schema?: string): Promise<void>;
}

export const sqliteAdapterViewMixin: SQLiteAdapterViewMixin = {
  async getView(
    this: SQLiteAdapter,
    _database: string,
    viewName: string,
    _schema?: string
  ): Promise<ViewDefinition> {
    const db = this.requireDb();
    const row = db
      .prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'view' AND name = ?`)
      .get(viewName) as { name: string; sql: string } | undefined;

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
    this: SQLiteAdapter,
    _database: string,
    definition: ViewDefinition,
    _schema?: string
  ): Promise<void> {
    const db = this.requireDb();
    // DROP + CREATE (SQLite has no CREATE OR REPLACE VIEW)
    db.prepare(`DROP VIEW IF EXISTS "${definition.name}"`).run();
    db.prepare(`CREATE VIEW "${definition.name}" AS ${definition.body}`).run();
  },

  async dropView(
    this: SQLiteAdapter,
    _database: string,
    viewName: string,
    _schema?: string
  ): Promise<void> {
    this.requireDb().prepare(`DROP VIEW IF EXISTS "${viewName}"`).run();
  }
};
