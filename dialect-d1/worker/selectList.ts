// What the text of a SELECT says about the columns of its result. D1 names them and nothing more, so where a value comes from
// (for an edit) and how to read it exactly (exactRead.ts) are worked out here. In doubt a column has no origin.

import { tokenize } from '@host/shared/sql';

type Token = ReturnType<typeof tokenize>[number];

interface SelectItem {
  /** `*` or `t.*`. */
  isStar: boolean;
  /** The item without its alias. */
  expression: string;
  /** The column, when the item is a bare name. */
  column?: string;
  /** A value that is the same when it is computed twice in one row, and that takes no `?`. */
  isRepeatable: boolean;
}

export interface SelectShape {
  items: SelectItem[];
  /** Where the list ends in the text, before the space in front of `FROM`. */
  listEnd: number;
  isDistinct: boolean;
  /** The table, when the query reads one and gives each of its rows at most once, as itself. */
  table?: string;
}

const NOT_REPEATABLE = /^(?:random|randomblob|changes|total_changes|last_insert_rowid)$/i;
const COMPOUND = /^(?:UNION|INTERSECT|EXCEPT)$/;
/** What may follow the one table of a query whose rows are rows of that table. */
const ROW_CLAUSES = /^(?:WHERE|ORDER|LIMIT)$/;
const NAME =
  /^(?:[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\])$/;

const word = (token: Token | undefined) => token?.value.toUpperCase() ?? '';
const isName = (token: Token | undefined): token is Token =>
  token !== undefined && NAME.test(token.value);

function unquote(name: string): string {
  const quote = name[0];
  if (quote === '[') return name.slice(1, -1);
  if (quote !== '"' && quote !== '`') return name;
  return name.slice(1, -1).replaceAll(quote + quote, quote);
}

function readItem(sql: string, tokens: Token[]): SelectItem {
  const last = tokens.length - 1;
  const isStar = tokens[last].value === '*' && (last === 0 || tokens[last - 1].value === '.');
  let end = tokens.length;
  if (word(tokens[last - 1]) === 'AS') end = last - 1;
  // `a b` is a with the alias b: a name right after the end of a value.
  else if (
    last > 0 &&
    isName(tokens[last]) &&
    !/^(?:END|ISNULL|NOTNULL)$/.test(word(tokens[last])) &&
    (/[\w"`\])']$/.test(tokens[last - 1].value) || tokens[last - 1].value === '?') &&
    !OPERATOR_WORDS.has(word(tokens[last - 1]))
  ) {
    end = last;
  }
  const value = tokens.slice(0, end);
  const isBareName =
    (value.length === 1 && isName(value[0]) && !VALUE_WORDS.has(word(value[0]))) ||
    (value.length === 3 && isName(value[0]) && value[1].value === '.' && isName(value[2]));
  return {
    isStar,
    expression: value.length > 0 ? sql.slice(value[0].start, value[end - 1].end) : '',
    ...(isBareName && { column: unquote(value[value.length - 1].value) }),
    isRepeatable:
      !isStar && !value.some(t => t.type === 'parameter' || NOT_REPEATABLE.test(unquote(t.value)))
  };
}

const OPERATOR_WORDS = new Set([
  'AND',
  'OR',
  'NOT',
  'IS',
  'IN',
  'LIKE',
  'GLOB',
  'MATCH',
  'REGEXP',
  'ESCAPE',
  'BETWEEN',
  'COLLATE',
  'FROM',
  'DISTINCT',
  'OVER',
  'CASE',
  'WHEN',
  'THEN',
  'ELSE'
]);
const VALUE_WORDS = new Set([
  'NULL',
  'TRUE',
  'FALSE',
  'CURRENT_DATE',
  'CURRENT_TIME',
  'CURRENT_TIMESTAMP'
]);

/** The one table after FROM, or nothing. `tokens` are those of depth 0. */
function readTable(tokens: Token[], from: number): string | undefined {
  let i = from + 1;
  if (!isName(tokens[i])) return undefined;
  if (tokens[i + 1]?.value === '.') {
    if (unquote(tokens[i].value).toLowerCase() !== 'main') return undefined;
    i += 2;
    if (!isName(tokens[i])) return undefined;
  }
  const table = unquote(tokens[i].value);
  i++;
  if (word(tokens[i]) === 'AS') i++;
  if (isName(tokens[i]) && !ROW_CLAUSES.test(word(tokens[i]))) i++;
  const next = tokens[i];
  // Also a table function: its `(` is what follows the name.
  if (next !== undefined && next.value !== ';' && !ROW_CLAUSES.test(word(next))) return undefined;
  return table;
}

const AGGREGATE =
  /^(?:avg|count|sum|total|min|max|group_concat|string_agg|median|percentile\w*|jsonb?_group_(?:array|object))$/i;

/** The index after the parenthesis that `open` starts, and whether a comma separates two values in it. */
function readCall(tokens: Token[], open: number): { end: number; hasComma: boolean } {
  let depth = 0;
  let hasComma = false;
  for (let i = open; i < tokens.length; i++) {
    if (tokens[i].value === '(') depth++;
    if (tokens[i].value === ',' && depth === 1) hasComma = true;
    if (tokens[i].value === ')' && --depth === 0) return { end: i + 1, hasComma };
  }
  return { end: tokens.length, hasComma };
}

/** Whether the query makes one row of many: `count(*)`, but not `count(*) OVER w`, `max(a, b)` or a subquery. */
function isGrouped(tokens: Token[]): boolean {
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].value === '(' && /^(?:SELECT|WITH|VALUES)$/.test(word(tokens[i + 1]))) {
      i = readCall(tokens, i).end - 1;
      continue;
    }
    if (/^(?:GROUP|HAVING)$/.test(word(tokens[i]))) return true;
    if (tokens[i + 1]?.value !== '(' || !AGGREGATE.test(unquote(tokens[i].value))) continue;
    const { end, hasComma } = readCall(tokens, i + 1);
    if (hasComma && /^(?:min|max)$/i.test(unquote(tokens[i].value))) continue;
    const next = word(tokens[end]) === 'FILTER' ? readCall(tokens, end + 1).end : end;
    if (word(tokens[next]) !== 'OVER') return true;
  }
  return false;
}

/** The parts of a single `SELECT`. Undefined for any other statement, one `WITH` something before it included. */
export function readSelect(sql: string): SelectShape | undefined {
  const tokens = tokenize(sql, 'd1').filter(t => t.type !== 'whitespace' && t.type !== 'comment');
  if (word(tokens[0]) !== 'SELECT') return undefined;
  let start = 1;
  if (word(tokens[1]) === 'DISTINCT' || word(tokens[1]) === 'ALL') start = 2;

  let depth = 0;
  const outer: Token[] = [];
  const items: Token[][] = [[]];
  let listEnd: number | undefined;
  for (const [i, token] of tokens.slice(start).entries()) {
    if (token.value === ')') depth--;
    if (depth === 0) {
      const upper = word(token);
      if (COMPOUND.test(upper)) return undefined;
      // `a IS DISTINCT FROM b` is a value.
      const isOperator = upper === 'FROM' && word(tokens[start + i - 1]) === 'DISTINCT';
      const endsList =
        !isOperator && /^(?:FROM|WHERE|GROUP|HAVING|WINDOW|ORDER|LIMIT|;)$/.test(upper);
      if (listEnd === undefined && endsList) listEnd = items.at(-1)?.at(-1)?.end;
      if (!isOperator) outer.push(token);
    }
    if (token.value === '(') depth++;
    if (listEnd !== undefined) continue;
    if (depth === 0 && token.value === ',') items.push([]);
    else items[items.length - 1].push(token);
  }
  if (items.some(item => item.length === 0)) return undefined;
  const from = outer.findIndex(t => word(t) === 'FROM');
  const table = from < 0 || isGrouped(tokens) ? undefined : readTable(outer, from);
  return {
    items: items.map(item => readItem(sql, item)),
    isDistinct: word(tokens[1]) === 'DISTINCT',
    listEnd: listEnd ?? tokens[tokens.length - 1].end,
    ...(table !== undefined && { table })
  };
}

export interface ColumnSource {
  /** The column of the table, when the value is that column as it is stored. */
  column?: string;
  /** SQL that gives the value again, in the same row. */
  expression?: string;
}

/** Where each column of the result comes from. Undefined when the list does not say it. */
export function columnSources(
  shape: SelectShape,
  columnNames: readonly string[]
): ColumnSource[] | undefined {
  const stars = shape.items.filter(item => item.isStar).length;
  if (stars > 1 || (stars === 1 && shape.table === undefined)) return undefined;
  const starWidth = columnNames.length - (shape.items.length - stars);
  if (starWidth < 0 || (stars === 0 && starWidth !== 0)) return undefined;
  const sources: ColumnSource[] = [];
  for (const { isStar, expression, column, isRepeatable } of shape.items) {
    if (!isStar) {
      sources.push({ column, ...(isRepeatable && { expression }) });
      continue;
    }
    for (const name of columnNames.slice(sources.length, sources.length + starWidth)) {
      sources.push({ column: name, expression: `"${name.replaceAll('"', '""')}"` });
    }
  }
  return sources;
}
