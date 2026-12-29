// ──────────────────────────────────────────────
// SQLiteAdapter — View management.
// ──────────────────────────────────────────────

import type { ObjectSaveResult, ViewDefinition } from '@shared/types/query.types';
import {
  readViewParts,
  viewSaveStatements
} from '@ext/dialect-sqlite/shared/family/sqliteObjectDdl';
import type { SQLiteAdapter } from './SQLiteAdapter';

export interface SQLiteAdapterViewMixin {
  getView(database: string, viewName: string, schema?: string): Promise<ViewDefinition>;
  createOrReplaceView(
    database: string,
    definition: ViewDefinition,
    schema?: string,
    originalName?: string
  ): Promise<ObjectSaveResult>;
  dropView(database: string, viewName: string, schema?: string): Promise<void>;
}

export const sqliteAdapterViewMixin: SQLiteAdapterViewMixin = {
  async getView(
    this: SQLiteAdapter,
    database: string,
    viewName: string,
    _schema?: string
  ): Promise<ViewDefinition> {
    const row = this.requireDb()
      .prepare(
        `SELECT name, sql FROM ${this.qualify(database, 'sqlite_master')} WHERE type = 'view' AND name = ?`
      )
      .get(viewName) as { name: string; sql: string } | undefined;

    if (!row) throw new Error(`View "${viewName}" not found`);
    return { name: row.name, body: readViewParts(row.sql).body };
  },

  async createOrReplaceView(
    this: SQLiteAdapter,
    database: string,
    definition: ViewDefinition,
    _schema?: string,
    originalName?: string
  ): Promise<ObjectSaveResult> {
    const db = this.requireDb();
    const master = this.qualify(database, 'sqlite_master');
    // Inside a transaction of the user this is a savepoint.
    const save = db.transaction((): ObjectSaveResult => {
      const stored = db
        .prepare(`SELECT name, sql FROM ${master} WHERE type = 'view' AND name = ? COLLATE NOCASE`)
        .get(originalName ?? null) as { name: string; sql: string } | undefined;
      const triggers = stored
        ? (db
            .prepare(
              `SELECT sql FROM ${master} WHERE type = 'trigger' AND tbl_name = ? COLLATE NOCASE ORDER BY rowid`
            )
            .pluck()
            .all(stored.name) as string[])
        : [];
      const statements = viewSaveStatements({
        definition,
        original: stored && { ...stored, triggers },
        schema: this.schemaFor(database)
      });
      for (const sql of statements) {
        const statement = db.prepare(sql);
        if (statement.reader) statement.all();
        else statement.run();
      }
      const isRenamed = stored !== undefined && stored.name !== definition.name;
      return { warnings: [], ...(isRenamed && { isRenamed }) };
    });
    return this.explainingLocks(save);
  },

  async dropView(
    this: SQLiteAdapter,
    database: string,
    viewName: string,
    _schema?: string
  ): Promise<void> {
    const drop = `DROP VIEW IF EXISTS ${this.qualify(database, viewName)}`;
    this.explainingLocks(() => this.requireDb().prepare(drop).run());
  }
};
