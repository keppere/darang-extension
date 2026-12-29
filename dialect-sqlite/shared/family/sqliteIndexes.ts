import type { IndexDefinition, IndexInfo } from '@shared/types/query.types';
import { parseCreateIndex } from './sqliteDdlParsing';
import { quoteSqliteIdent } from './sqliteTokens';

const q = quoteSqliteIdent;

/**
 * `CREATE [UNIQUE] INDEX` for one non-primary index, for the preview and both adapters. An entry marked in
 * `expressions` is written as it stands; every other one is an identifier.
 */
export function buildIndexSql(
  tableName: string,
  idx: IndexDefinition,
  {
    ifNotExists = false,
    schema,
    liveSql
  }: {
    ifNotExists?: boolean;
    schema?: string;
    /** The stored statement of the index this one replaces: the editor does not show its collations, so they are kept. */
    liveSql?: string;
  } = {}
): string {
  const live = liveSql ? parseCreateIndex(liveSql) : undefined;
  const collate = (column: string) => {
    const at = live?.columns.findIndex(c => c.toLowerCase() === column.toLowerCase()) ?? -1;
    const collation = live?.collations?.[at];
    return collation ? ` COLLATE ${collation}` : '';
  };
  const columns = idx.columns.map(
    (c, i) => `${idx.expressions?.[i] ? c : q(c)}${collate(c)}${idx.descending?.[i] ? ' DESC' : ''}`
  );
  const where = idx.predicate?.trim() ? ` WHERE ${idx.predicate.trim()}` : '';
  const idxTarget = schema && schema !== 'main' ? `${q(schema)}.${q(idx.name)}` : q(idx.name);
  return `CREATE ${idx.unique ? 'UNIQUE ' : ''}INDEX ${ifNotExists ? 'IF NOT EXISTS ' : ''}${idxTarget} ON ${q(tableName)} (${columns.join(', ')})${where}`;
}

/** A row of `PRAGMA index_list`. */
export interface IndexListRow extends Record<string, unknown> {
  name: string;
  unique: number;
  origin: string;
  partial: number;
}

/** A row of `PRAGMA index_xinfo`. `name` is null for an expression; `key` is 0 for a column that is not part of the key. */
export interface IndexColumnRow extends Record<string, unknown> {
  name: string | null;
  desc: number;
  key: number;
}

/** Whether only the stored `CREATE INDEX` tells everything about the index. */
export const needsIndexSql = (idx: IndexListRow) => idx.origin === 'c' || idx.partial === 1;

/** What the pragmas and the stored statement say about an index, together. */
export function readIndexInfo(
  idx: IndexListRow,
  rows: IndexColumnRow[],
  createSql: string | null | undefined
): IndexInfo {
  const keyColumns = rows.filter(c => c.key === 1);
  const parsed = createSql ? parseCreateIndex(createSql) : undefined;
  const descending = keyColumns.map((c, i) => c.desc === 1 || (parsed?.descending[i] ?? false));
  const expressions = keyColumns.map(c => c.name === null);
  return {
    name: idx.name,
    unique: idx.unique === 1,
    columns: keyColumns.map((c, i) => c.name ?? parsed?.columns[i] ?? `<expr ${i + 1}>`),
    type: 'BTREE',
    descending: descending.some(Boolean) ? descending : undefined,
    expressions: expressions.some(Boolean) ? expressions : undefined,
    predicate: parsed?.predicate,
    origin: idx.name.startsWith('sqlite_autoindex_') ? 'auto' : (idx.origin as IndexInfo['origin']),
    ...(idx.origin === 'c' && createSql ? { createOptions: createSql } : {})
  };
}
