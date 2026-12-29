// ──────────────────────────────────────────────
// MySQLAdapter — View management.
// ──────────────────────────────────────────────

import type { ViewDefinition } from '@shared/types/query.types';
import type { MySQLAdapter } from './MySQLAdapter';
import {
  maskMysqlNonCode,
  readMysqlDefinerPart,
  skipWhitespace
} from '@ext/dialect-mysql/shared/mysqlIdent';
import { definerClause } from './mysqlObjectSave';

export interface MySQLAdapterViewMixin {
  getView(database: string, viewName: string): Promise<ViewDefinition>;
  createOrReplaceView(database: string, definition: ViewDefinition): Promise<void>;
  dropView(database: string, viewName: string): Promise<void>;
}

/** Extracts the raw `DEFINER` token (e.g. `` `alice`@`%` `` or `"root"@"localhost"`) from a masked header. */
function parseViewDefiner(raw: string, headerMasked: string): string | undefined {
  const kw = /\bDEFINER\s*=\s*/i.exec(headerMasked);
  if (!kw) return undefined;
  let i = kw.index + kw[0].length;
  const curUser = /^CURRENT_USER(?:\s*\(\s*\))?/i.exec(headerMasked.slice(i));
  if (curUser) {
    return raw.slice(i, i + curUser[0].length).trim();
  }
  const user = readMysqlDefinerPart(raw, i);
  if (!user) return undefined;
  i = skipWhitespace(headerMasked, user.end);
  if (headerMasked[i] === '@') {
    const host = readMysqlDefinerPart(raw, i + 1);
    if (!host) return undefined;
    return raw.slice(user.start, host.end).trim();
  }
  return raw.slice(user.start, user.end).trim();
}

export const mysqlAdapterViewMixin: MySQLAdapterViewMixin = {
  async getView(this: MySQLAdapter, database: string, viewName: string): Promise<ViewDefinition> {
    const q = (n: string) => this.quoteIdentifier(n);
    const result = await this.query<{ 'Create View': string; character_set_client: string }>(
      `SHOW CREATE VIEW ${q(database)}.${q(viewName)}`
    );
    const raw = result.rows[0]?.['Create View'] || '';
    const masked = maskMysqlNonCode(raw);

    // Search for the AS keyword after the VIEW keyword so quoted view names or definers containing AS don't match.
    const viewKw = /\bVIEW\b/i.exec(masked);
    const asMatch = viewKw ? /\bAS\b/i.exec(masked.slice(viewKw.index + viewKw[0].length)) : null;
    const asIdx = asMatch && viewKw ? viewKw.index + viewKw[0].length + asMatch.index : -1;
    const headerMasked = asIdx !== -1 ? masked.slice(0, asIdx) : masked;

    let body = asIdx !== -1 ? raw.slice(asIdx + 2).trim() : raw;
    let checkOption: ViewDefinition['checkOption'] = 'NONE';
    if (body) {
      const bodyMasked = maskMysqlNonCode(body);
      const checkMatch = /\s+WITH\s+(CASCADED|LOCAL)\s+CHECK\s+OPTION\s*;?\s*$/i.exec(bodyMasked);
      if (checkMatch) {
        checkOption = checkMatch[1].toUpperCase() as 'CASCADED' | 'LOCAL';
        body = body.slice(0, checkMatch.index).trim();
      }
    }

    const algoMatch = headerMasked.match(/\bALGORITHM\s*=\s*(\w+)/i);
    const algorithm = (algoMatch?.[1]?.toUpperCase() || 'UNDEFINED') as ViewDefinition['algorithm'];

    const secMatch = headerMasked.match(/\bSQL\s+SECURITY\s+(\w+)/i);
    const securityType = (secMatch?.[1]?.toUpperCase() ||
      'DEFINER') as ViewDefinition['securityType'];

    const definer = parseViewDefiner(raw, headerMasked);

    return { name: viewName, body, algorithm, securityType, checkOption, definer };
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
    const definer = definerClause(definition.definer);
    const sec = definition.securityType ? `SQL SECURITY ${definition.securityType} ` : '';
    const check =
      definition.checkOption && definition.checkOption !== 'NONE'
        ? ` WITH ${definition.checkOption} CHECK OPTION`
        : '';
    const sql = `CREATE OR REPLACE ${algo}${definer}${sec}VIEW ${q(database)}.${q(definition.name)} AS ${definition.body}${check}`;
    await this.query(sql);
  },

  async dropView(this: MySQLAdapter, database: string, viewName: string): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    await this.query(`DROP VIEW ${q(database)}.${q(viewName)}`);
  }
};
