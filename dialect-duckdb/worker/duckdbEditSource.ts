// ──────────────────────────────────────────────
// Which table a DuckDB result grid can be edited back into.
//
// DuckDB reports no column origin, so the grid's editability comes from reading the SELECT itself. Only the
// shape whose rows are known to be the table's own rows qualifies: one table, a select list of plain columns
// and `*`, and nothing but WHERE / ORDER BY / LIMIT / OFFSET after it. Anything else (a join, GROUP BY,
// DISTINCT, a set operation, a CTE, a subquery, an expression nobody named) is shown read-only: a wrong guess
// here writes to the wrong row.
// ──────────────────────────────────────────────

import { tokenize, type Token } from '@host/shared/sql';

export type SelectItem =
  | { kind: 'star' }
  | { kind: 'column'; name: string; alias?: string }
  | { kind: 'expression'; alias?: string };

export interface EditSource {
  /** The table as written: up to catalog.schema.table, each part unquoted. */
  parts: string[];
  /** The alias the table is given, or its own name. Qualifies `alias.column` and `alias.*`. */
  qualifier: string;
  items: SelectItem[];
}

/** `"we""ird"` → `we"ird`; a bare name is returned as written. */
export function unquoteIdentifier(value: string): string {
  return value.startsWith('"') ? value.slice(1, -1).replace(/""/g, '"') : value;
}

const isName = (t: Token | undefined): t is Token =>
  !!t && (t.type === 'identifier' || (t.type === 'keyword' && /^[a-z_][a-z0-9_]*$/i.test(t.value)));

/** Words that follow the table and keep the rows the table's own. */
const ROW_PRESERVING_TAIL = new Set(['where', 'order', 'limit', 'offset']);

/** Words after WHERE that give other rows than the table's own. */
const OTHER_ROWS = new Set([
  'union',
  'intersect',
  'except',
  'group',
  'having',
  'window',
  'qualify'
]);

function keepsRows(tail: Token[]): boolean {
  let depth = 0;
  return tail.every(({ value }) => {
    if (value === '(') depth++;
    else if (value === ')') depth--;
    return depth > 0 || !OTHER_ROWS.has(value.toLowerCase());
  });
}

function parseSelectItem(tokens: Token[], qualifier: string): SelectItem {
  let alias: string | undefined;
  let body = tokens;
  const asAt = tokens.length >= 3 ? tokens.length - 2 : -1;
  if (asAt > 0 && tokens[asAt].value.toLowerCase() === 'as' && isName(tokens[asAt + 1])) {
    alias = unquoteIdentifier(tokens[asAt + 1].value);
    body = tokens.slice(0, asAt);
  }
  const isQualifier = (t: Token) =>
    unquoteIdentifier(t.value).toLowerCase() === qualifier.toLowerCase();

  if (body.length === 1 && body[0].value === '*') return { kind: 'star' };
  if (body.length === 1 && isName(body[0])) {
    return { kind: 'column', name: unquoteIdentifier(body[0].value), alias };
  }
  if (body.length === 3 && isName(body[0]) && body[1].value === '.' && isQualifier(body[0])) {
    if (body[2].value === '*') return alias ? { kind: 'expression', alias } : { kind: 'star' };
    if (isName(body[2])) return { kind: 'column', name: unquoteIdentifier(body[2].value), alias };
  }
  return { kind: 'expression', alias };
}

/** The editable source of a statement, or null when its rows are not simply one table's rows. */
export function parseEditSource(sql: string): EditSource | null {
  const tokens = tokenize(sql, 'duckdb').filter(
    t => t.type !== 'whitespace' && t.type !== 'comment'
  );
  while (tokens.at(-1)?.value === ';') tokens.pop();
  if (tokens.some(t => t.value === ';') || tokens[0]?.value.toLowerCase() !== 'select') return null;

  // The select list runs to the first top-level FROM.
  let i = 1;
  if (tokens[i]?.value.toLowerCase() === 'distinct') return null;
  if (tokens[i]?.value.toLowerCase() === 'all') i++;
  const listStart = i;
  let depth = 0;
  for (; i < tokens.length; i++) {
    const v = tokens[i].value;
    if (v === '(' || v === '[' || v === '{') depth++;
    else if (v === ')' || v === ']' || v === '}') depth--;
    else if (depth === 0 && v.toLowerCase() === 'from') break;
  }
  if (i >= tokens.length || depth !== 0) return null;
  const list = tokens.slice(listStart, i);

  // The table: name(.name){0,2}
  i++;
  const parts: string[] = [];
  while (isName(tokens[i])) {
    parts.push(unquoteIdentifier(tokens[i].value));
    i++;
    if (tokens[i]?.value === '.') i++;
    else break;
  }
  if (parts.length === 0 || parts.length > 3) return null;

  // An alias, then only row-preserving clauses.
  let qualifier = parts[parts.length - 1];
  if (tokens[i]?.value.toLowerCase() === 'as' && isName(tokens[i + 1])) {
    qualifier = unquoteIdentifier(tokens[i + 1].value);
    i += 2;
  } else if (isName(tokens[i]) && !ROW_PRESERVING_TAIL.has(tokens[i].value.toLowerCase())) {
    qualifier = unquoteIdentifier(tokens[i].value);
    i++;
  }
  if (i < tokens.length && !ROW_PRESERVING_TAIL.has(tokens[i].value.toLowerCase())) return null;
  if (!keepsRows(tokens.slice(i))) return null;

  // Split the select list on top-level commas.
  const groups: Token[][] = [[]];
  depth = 0;
  for (const t of list) {
    if (t.value === '(' || t.value === '[' || t.value === '{') depth++;
    else if (t.value === ')' || t.value === ']' || t.value === '}') depth--;
    if (depth === 0 && t.value === ',') groups.push([]);
    else groups[groups.length - 1].push(t);
  }
  if (groups.some(g => g.length === 0)) return null;
  return { parts, qualifier, items: groups.map(g => parseSelectItem(g, qualifier)) };
}

/**
 * Maps each result column to the table column it shows, by its place: `SELECT *, b AS name` has two columns called `name`.
 * `null` marks a column that is not a plain table column. An expression without an alias may be several columns
 * (`COLUMNS(*)`), so the whole result is then read-only: returns null.
 */
export function mapResultColumns(
  source: EditSource,
  resultCount: number,
  tableColumns: string[]
): (string | null)[] | null {
  const byLower = new Map(tableColumns.map(c => [c.toLowerCase(), c]));
  if (source.items.some(it => it.kind === 'expression' && !it.alias)) return null;
  const shown = source.items.flatMap((it): (string | null)[] => {
    if (it.kind === 'star') return tableColumns;
    return [it.kind === 'column' ? (byLower.get(it.name.toLowerCase()) ?? null) : null];
  });
  return shown.length === resultCount ? shown : null;
}
