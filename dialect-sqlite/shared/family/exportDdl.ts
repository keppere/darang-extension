import type { TriggerDefinition } from '@shared/types/query.types';
import { quoteBackticked } from '@host/shared/dialects/sqlSyntax';
import { tokenize } from '@host/shared/sqlTokenizer';
import { resolveTriggerDdl } from './sqliteDdlParsing';

export interface SqliteMasterQueryable {
  query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
    database?: string
  ): Promise<{ rows: T[] }>;
}

/** A stored text can end in a `--` comment, which would take in a semicolon on the same line. */
function terminated(sql: string): string {
  const text = sql.trim();
  if (tokenize(text, 'sqlite').at(-1)?.value.startsWith('--')) return `${text}\n;`;
  return text.endsWith(';') ? text : `${text};`;
}

async function storedSql(
  source: SqliteMasterQueryable,
  database: string,
  condition: string,
  name: string
): Promise<string[]> {
  const { rows } = await source.query<{ sql: string }>(
    `SELECT sql FROM sqlite_master WHERE ${condition}`,
    [name],
    database
  );
  return rows.map(row => terminated(row.sql));
}

/** The `CREATE TABLE` text as stored in `sqlite_master`, and that of its indexes. A `UNIQUE` or key index has none. */
export async function sqliteMasterTableDdl(
  source: SqliteMasterQueryable,
  database: string,
  table: string
): Promise<string> {
  const create = await storedSql(source, database, "type = 'table' AND name = ?", table);
  if (create.length === 0) throw new Error(`Table "${table}" not found`);
  const indexes = await storedSql(
    source,
    database,
    "type = 'index' AND tbl_name = ? AND sql IS NOT NULL ORDER BY rowid",
    table
  );
  return [...create, ...indexes].join('\n');
}

/** The `CREATE VIEW` text as stored, which has the column list too. */
export async function sqliteMasterViewDdl(
  source: SqliteMasterQueryable,
  database: string,
  view: string
): Promise<string> {
  const [create] = await storedSql(source, database, "type = 'view' AND name = ?", view);
  if (!create) throw new Error(`View "${view}" not found`);
  return create;
}

/**
 * The statements that give an AUTOINCREMENT table the last key it handed out, which can be past the last row. A target that
 * is further along stays there, or it would hand out a key twice.
 */
export async function sqliteAutoIncrementSql(
  source: SqliteMasterQueryable,
  database: string,
  table: string
): Promise<string[]> {
  // The table exists only in a database that has an AUTOINCREMENT table.
  const { rows: counters } = await source.query(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'`,
    [],
    database
  );
  if (counters.length === 0) return [];
  const { rows } = await source.query<{ seq: string }>(
    `SELECT CAST(seq AS TEXT) AS seq FROM sqlite_sequence WHERE name = ?`,
    [table],
    database
  );
  const seq = rows[0]?.seq;
  if (!seq || !/^-?\d+$/.test(seq)) return [];
  const name = `'${table.replace(/'/g, "''")}'`;
  return [
    `INSERT INTO sqlite_sequence (name, seq) SELECT ${name}, 0 WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = ${name});`,
    `UPDATE sqlite_sequence SET seq = max(seq, ${seq}) WHERE name = ${name};`
  ];
}

export function resolveSqliteTriggerDdl(trgDef: TriggerDefinition): string {
  // Prefer the verbatim stored statement; `getTrigger` returns just the action body,
  // so fall back to rebuilding the full `CREATE TRIGGER …` from the structured fields.
  return terminated(trgDef.rawSql?.trim() || resolveTriggerDdl(trgDef));
}

// The family reads backtick-quoted names too; its dumps have always written drops this way, and the export snapshots pin it.
/** `DROP TRIGGER IF EXISTS` for a dump of this family. */
export const sqliteDropTriggerSql = (name: string): string =>
  `DROP TRIGGER IF EXISTS ${quoteBackticked(name)};`;
/** `DROP VIEW IF EXISTS` for a dump of this family. */
export const sqliteDropViewSql = (name: string): string =>
  `DROP VIEW IF EXISTS ${quoteBackticked(name)};`;
