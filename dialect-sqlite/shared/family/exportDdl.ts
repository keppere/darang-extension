import type { TriggerDefinition, ViewDefinition } from '@shared/types/query.types';
import { quoteBackticked, quoteDoubleQuoted } from '@host/shared/dialects/sqlSyntax';
import { resolveTriggerDdl } from './sqliteDdlParsing';

export interface SqliteMasterQueryable {
  query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
    database?: string
  ): Promise<{ rows: T[] }>;
}

/** The `CREATE TABLE` text as stored in `sqlite_master`. */
export async function sqliteMasterTableDdl(
  source: SqliteMasterQueryable,
  database: string,
  table: string
): Promise<string> {
  const res = await source.query<{ sql: string }>(
    `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`,
    [table],
    database
  );
  return (res.rows[0]?.sql || '') + ';';
}

export function formatSqliteViewDdl(viewDef: Pick<ViewDefinition, 'name' | 'body'>): string {
  return `CREATE VIEW ${quoteDoubleQuoted(viewDef.name)} AS ${viewDef.body};`;
}

export function resolveSqliteTriggerDdl(trgDef: TriggerDefinition): string {
  // Prefer the verbatim stored statement; `getTrigger` returns just the action body,
  // so fall back to rebuilding the full `CREATE TRIGGER …` from the structured fields.
  const full = trgDef.rawSql?.trim() || resolveTriggerDdl(trgDef);
  return full.trim().endsWith(';') ? full.trim() : full.trim() + ';';
}

// The family reads backtick-quoted names too; its dumps have always written drops this way, and the export snapshots pin it.
/** `DROP TRIGGER IF EXISTS` for a dump of this family. */
export const sqliteDropTriggerSql = (name: string): string =>
  `DROP TRIGGER IF EXISTS ${quoteBackticked(name)};`;
/** `DROP VIEW IF EXISTS` for a dump of this family. */
export const sqliteDropViewSql = (name: string): string =>
  `DROP VIEW IF EXISTS ${quoteBackticked(name)};`;
