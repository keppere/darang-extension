// ──────────────────────────────────────────────
// MySQLAdapter — View management.
// ──────────────────────────────────────────────

import type { ViewDefinition } from '@shared/types/query.types';
import type { MySQLAdapter } from './MySQLAdapter';

export interface MySQLAdapterViewMixin {
  getView(database: string, viewName: string): Promise<ViewDefinition>;
  createOrReplaceView(database: string, definition: ViewDefinition): Promise<void>;
  dropView(database: string, viewName: string): Promise<void>;
}

export const mysqlAdapterViewMixin: MySQLAdapterViewMixin = {
  async getView(this: MySQLAdapter, database: string, viewName: string): Promise<ViewDefinition> {
    const q = (n: string) => this.quoteIdentifier(n);
    const result = await this.query<{ 'Create View': string; character_set_client: string }>(
      `SHOW CREATE VIEW ${q(database)}.${q(viewName)}`
    );
    const raw = result.rows[0]?.['Create View'] || '';

    // Extract the SELECT body after "AS"
    const asIdx = raw.search(/\bAS\b/i);
    const body = asIdx !== -1 ? raw.slice(asIdx + 2).trim() : raw;

    // Extract algorithm
    const algoMatch = raw.match(/ALGORITHM\s*=\s*(\w+)/i);
    const algorithm = (algoMatch?.[1]?.toUpperCase() || 'UNDEFINED') as ViewDefinition['algorithm'];

    // Extract security type
    const secMatch = raw.match(/SQL SECURITY\s+(\w+)/i);
    const securityType = (secMatch?.[1]?.toUpperCase() ||
      'DEFINER') as ViewDefinition['securityType'];

    return { name: viewName, body, algorithm, securityType, checkOption: 'NONE' };
  },

  async createOrReplaceView(
    this: MySQLAdapter,
    database: string,
    definition: ViewDefinition
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    const algo =
      definition.algorithm && definition.algorithm !== 'UNDEFINED'
        ? `ALGORITHM = ${definition.algorithm} `
        : '';
    const sec = definition.securityType ? `SQL SECURITY ${definition.securityType} ` : '';
    const check =
      definition.checkOption && definition.checkOption !== 'NONE'
        ? ` WITH ${definition.checkOption} CHECK OPTION`
        : '';
    const sql = `CREATE OR REPLACE ${algo}${sec}VIEW ${q(database)}.${q(definition.name)} AS ${definition.body}${check}`;
    await this.query(sql);
  },

  async dropView(this: MySQLAdapter, database: string, viewName: string): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    await this.query(`DROP VIEW ${q(database)}.${q(viewName)}`);
  }
};
