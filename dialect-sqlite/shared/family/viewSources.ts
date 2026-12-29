import { tokenize } from '@host/shared/sql';

/** A view of the database, with its stored statement. */
export interface StoredView {
  name: string;
  sql: string;
}

const COMPOUND_OR_CTE = new Set(['union', 'intersect', 'except', 'with']);
const BEFORE_SOURCE = new Set(['from', 'join', ',', '(', '.']);
const BEFORE_COLUMN = new Set(['select', 'distinct', 'all', ',', '(']);

const unquoted = (word: string) => word.replace(/^["`[]|["`\]]$/g, '');

interface Reads {
  words: Set<string>;
  /** How often each name stands where a table can stand. */
  counts: Map<string, number>;
  /** `SELECT (SELECT name FROM t …)`: SQLite says that the column is `t.name`. */
  hasScalarSubquery: boolean;
}

function readsOf(sql: string): Reads {
  const words = tokenize(sql, 'sqlite')
    .filter(token => token.type !== 'whitespace' && token.type !== 'comment')
    .map(token => token.value.toLowerCase());
  const counts = new Map<string, number>();
  let hasScalarSubquery = false;
  words.forEach((word, i) => {
    if (word === '(' && words[i + 1] === 'select' && BEFORE_COLUMN.has(words[i - 1])) {
      hasScalarSubquery = true;
    }
    if (!BEFORE_SOURCE.has(words[i - 1]) || words[i + 1] === '.' || words[i + 1] === '(') return;
    const name = unquoted(word);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  });
  return { words: new Set(words), counts, hasScalarSubquery };
}

/**
 * The tables of which a result can hold several rows in one row. SQLite names the table under a view or a scalar subquery for
 * a column, and not which of its rows, so a cell of one would be saved to another. Counts more than too few: a name in the
 * select list can pass for a table. Without a view or such a subquery there are none: the host reads the statement itself.
 */
export function tablesReadTwiceUnseen(
  sql: string,
  tables: readonly string[],
  views: readonly StoredView[]
): string[] {
  const statement = readsOf(sql);
  const viewSql = new Map(views.map(view => [view.name.toLowerCase(), view.sql]));
  const used: Reads[] = [statement];
  const totals = new Map<string, number>();

  const count = ({ counts }: Reads, times: number, path: readonly string[]): void => {
    for (const [name, own] of counts) {
      totals.set(name, (totals.get(name) ?? 0) + own * times);
      const body = viewSql.get(name);
      if (body === undefined || path.includes(name)) continue;
      const reads = readsOf(body);
      used.push(reads);
      count(reads, own * times, [...path, name]);
    }
  };
  count(statement, 1, []);

  if (used.length === 1 && !statement.hasScalarSubquery) return [];
  if (used.some(({ words }) => [...COMPOUND_OR_CTE].some(word => words.has(word))))
    return [...tables];
  return tables.filter(table => (totals.get(table.toLowerCase()) ?? 0) > 1);
}
