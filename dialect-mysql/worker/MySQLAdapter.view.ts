// ──────────────────────────────────────────────
// MySQLAdapter — View management.
// ──────────────────────────────────────────────

import type { ObjectSaveResult, ViewDefinition } from '@shared/types/query.types';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/worker/log';
import type { MySQLAdapter } from './MySQLAdapter';
import {
  maskMysqlNonCode,
  readMysqlDefinerPart,
  skipWhitespace
} from '@ext/dialect-mysql/shared/mysqlIdent';
import { giveGrants, readViewGrants } from './mysqlGrants';
import {
  definerClause,
  effectiveSettings,
  exactNameFirst,
  objectSettings
} from './mysqlObjectSave';

const log = rootLog.child('mysql');

export interface MySQLAdapterViewMixin {
  getView(database: string, viewName: string): Promise<ViewDefinition>;
  createOrReplaceView(
    database: string,
    definition: ViewDefinition,
    schema?: string,
    originalName?: string
  ): Promise<ObjectSaveResult>;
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
    definition: ViewDefinition,
    _schema?: string,
    originalName?: string
  ): Promise<ObjectSaveResult> {
    const q = (n: string) => this.quoteIdentifier(n);
    // A new view has nothing to keep, and its name must be free.
    const { rows } =
      originalName === undefined
        ? { rows: [] }
        : await this.query<{
            characterSetClient: string;
            collationConnection: string;
            definer: string | null;
            foldsCase: number;
          }>(
            `SELECT CHARACTER_SET_CLIENT AS characterSetClient, COLLATION_CONNECTION AS collationConnection, DEFINER AS definer,
              @@lower_case_table_names <> 0 AS foldsCase
       FROM information_schema.VIEWS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ${exactNameFirst('TABLE_NAME')} LIMIT 1`,
            [database, originalName, originalName]
          );
    const prior = rows[0];
    const settings = effectiveSettings(
      { definer: definition.definer },
      prior ? { ...prior, definer: prior.definer ?? undefined } : null
    );
    const fold = (name?: string) => (Number(prior?.foldsCase) ? name?.toLowerCase() : name);
    const isRename = originalName !== undefined && fold(originalName) !== fold(definition.name);

    const algo =
      definition.algorithm && definition.algorithm !== 'UNDEFINED'
        ? `ALGORITHM = ${definition.algorithm} `
        : '';
    const sec = definition.securityType ? `SQL SECURITY ${definition.securityType} ` : '';
    const check =
      definition.checkOption && definition.checkOption !== 'NONE'
        ? ` WITH ${definition.checkOption} CHECK OPTION`
        : '';
    const verb = originalName === undefined || isRename ? 'CREATE' : 'CREATE OR REPLACE';
    const sql = `${verb} ${algo}${definerClause(settings.definer)}${sec}VIEW ${q(database)}.${q(definition.name)} AS ${definition.body}${check}`;
    const save = () => this.runOnOwnConnection([...objectSettings(settings, sql), sql], database);
    if (!isRename || !prior) {
      await save();
      return { warnings: [] };
    }

    const grants = await readViewGrants(this, database, originalName, definition.name);
    await save();
    try {
      await this.dropView(database, originalName);
    } catch (err) {
      await bestEffort(
        this.dropView(database, definition.name),
        'drop the view under its new name',
        log
      );
      throw err;
    }
    // The permissions on a view outlive it, so the new name gets them only once the save cannot be taken back.
    return { warnings: await giveGrants(this, grants), isRenamed: true };
  },

  async dropView(this: MySQLAdapter, database: string, viewName: string): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    await this.query(`DROP VIEW ${q(database)}.${q(viewName)}`);
  }
};
