// The stored text of views and triggers: reading its parts, and the statements that save a view.

import type { ViewDefinition } from '@shared/types/query.types';
import { quoteDoubleQuoted } from '@host/shared/dialects/sqlSyntax';
import { tokenize } from '@host/shared/sqlTokenizer';

interface CreateHeader {
  /** Where the name starts, a schema before it included. */
  nameStart: number;
  nameEnd: number;
  /** The tokens after the name, without blanks and comments. */
  rest: { value: string; start: number; end: number }[];
}

/** The name of a `CREATE … VIEW` or `CREATE … TRIGGER`. Undefined for any other text. */
function readCreateHeader(sql: string): CreateHeader | undefined {
  const tokens = tokenize(sql, 'sqlite').filter(
    t => t.type !== 'whitespace' && t.type !== 'comment'
  );
  const word = (index: number) => tokens[index]?.value.toUpperCase();
  let i = tokens.findIndex(t => /^(?:VIEW|TRIGGER)$/i.test(t.value));
  if (i < 0) return undefined;
  i++;
  if (word(i) === 'IF' && word(i + 1) === 'NOT' && word(i + 2) === 'EXISTS') i += 3;
  const last = word(i + 1) === '.' ? i + 2 : i;
  if (!tokens[last]) return undefined;
  return {
    nameStart: tokens[i].start,
    nameEnd: tokens[last].end,
    rest: tokens.slice(last + 1)
  };
}

export interface SqliteViewParts {
  /** The SELECT after `AS`. */
  body: string;
  /** `(a, b)` as it is written after the name, or nothing. */
  columnList: string;
}

/** Splits the stored `CREATE VIEW`. */
export function readViewParts(sql: string): SqliteViewParts {
  const header = readCreateHeader(sql);
  // Only a quoted name can be the word AS inside the column list.
  const as = header?.rest.find(t => t.value.toUpperCase() === 'AS');
  if (!header || !as) return { body: sql, columnList: '' };
  return {
    body: sql.slice(as.end).trim(),
    columnList: header.rest[0].value === '(' ? sql.slice(header.rest[0].start, as.start).trim() : ''
  };
}

/** The same `CREATE VIEW` or `CREATE TRIGGER`, for the object of that schema. */
export function inSchema(sql: string, schema: string): string {
  const header = readCreateHeader(sql);
  if (!header) return sql;
  const nameToken = sql.slice(header.nameStart, header.nameEnd);
  const dot = tokenize(nameToken, 'sqlite').find(t => t.value === '.');
  const name = dot ? nameToken.slice(dot.end).trim() : nameToken;
  return `${sql.slice(0, header.nameStart)}${quoteDoubleQuoted(schema)}.${name}${sql.slice(header.nameEnd)}`;
}

/** The same `CREATE TRIGGER` on the view `target`. */
function onView(sql: string, target: string): string {
  const { rest = [] } = readCreateHeader(sql) ?? {};
  const on = rest.findIndex(t => t.value.toUpperCase() === 'ON');
  if (on < 0) return sql;
  const first = rest[on + 1];
  const last = rest[on + 2]?.value === '.' ? rest[on + 3] : first;
  return `${sql.slice(0, first.start)}${quoteDoubleQuoted(target)}${sql.slice(last.end)}`;
}

export interface SqliteViewSave {
  definition: Pick<ViewDefinition, 'name' | 'body'>;
  /** The view that is edited, as it is stored, and its triggers. Left out for a new one, whose name must be free. */
  original?: { name: string; sql: string; triggers: string[] };
  /** The schema the view is in, for a connection with more than one. */
  schema?: string;
}

/**
 * The statements that save a view. There is no `ALTER VIEW`, and a `DROP VIEW` takes the triggers of the view with it, so
 * they have to run in one transaction.
 */
export function viewSaveStatements({ definition, original, schema }: SqliteViewSave): string[] {
  const at = (name: string) =>
    (schema ? `${quoteDoubleQuoted(schema)}.` : '') + quoteDoubleQuoted(name);
  const columnList = original ? readViewParts(original.sql).columnList : '';
  const body = definition.body.trim().replace(/;\s*$/, '');
  const create = `CREATE VIEW ${at(definition.name)}${columnList && ` ${columnList}`} AS ${body}`;
  // A SELECT that names a missing table, or has another number of columns than the list, is accepted, and then every read of
  // the view fails.
  const read = `SELECT 1 FROM ${at(definition.name)} LIMIT 0`;
  if (!original) return [create, read];
  const triggers = original.triggers
    .map(sql => (original.name === definition.name ? sql : onView(sql, definition.name)))
    .map(sql => (schema ? inSchema(sql, schema) : sql));
  return [`DROP VIEW ${at(original.name)}`, create, read, ...triggers];
}
