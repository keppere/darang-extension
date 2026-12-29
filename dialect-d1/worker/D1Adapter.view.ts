// ──────────────────────────────────────────────
// D1Adapter — View management.
// ──────────────────────────────────────────────

import type { ObjectSaveResult, ViewDefinition } from '@shared/types/query.types';
import {
  readViewParts,
  viewSaveStatements
} from '@ext/dialect-sqlite/shared/family/sqliteObjectDdl';
import type { D1Adapter } from './D1Adapter';

export interface D1AdapterViewMixin {
  getView(database: string, viewName: string, schema?: string): Promise<ViewDefinition>;
  createOrReplaceView(
    database: string,
    definition: ViewDefinition,
    schema?: string,
    originalName?: string
  ): Promise<ObjectSaveResult>;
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
    return { name: row.name, body: readViewParts(row.sql).body };
  },

  async createOrReplaceView(
    this: D1Adapter,
    database: string,
    definition: ViewDefinition,
    _schema?: string,
    originalName?: string
  ): Promise<ObjectSaveResult> {
    const [found] =
      originalName === undefined
        ? []
        : await this.execute(
            database,
            `SELECT name, type, sql FROM sqlite_master
             WHERE (type = 'view' AND name = ?1 COLLATE NOCASE) OR (type = 'trigger' AND tbl_name = ?1 COLLATE NOCASE)
             ORDER BY rowid`,
            [originalName]
          );
    const rows = (found?.results ?? []) as { name: string; type: string; sql: string }[];
    const stored = rows.find(row => row.type === 'view');
    const triggers = rows.filter(row => row.type === 'trigger').map(row => row.sql);
    const statements = viewSaveStatements({
      definition,
      original: stored && { name: stored.name, sql: stored.sql, triggers }
    });
    // One request is one transaction. The line break ends a comment at the end of a statement.
    await this.execute(database, statements.join('\n;\n'));
    const isRenamed = stored !== undefined && stored.name !== definition.name;
    return { warnings: [], ...(isRenamed && { isRenamed }) };
  },

  async dropView(
    this: D1Adapter,
    database: string,
    viewName: string,
    _schema?: string
  ): Promise<void> {
    await this.execute(database, `DROP VIEW IF EXISTS ${this.quoteIdentifier(viewName)}`);
  }
};
