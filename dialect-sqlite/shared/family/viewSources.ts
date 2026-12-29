/** A view of the database, with its stored statement. */
export interface StoredView {
  name: string;
  sql: string;
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const mentions = (sql: string, name: string) =>
  new RegExp(`(?<![\\w$])${escaped(name)}(?![\\w$])`, 'i').test(sql);
const readsTwice = (sql: string, table: string) =>
  (
    sql.match(
      new RegExp(`(?:\\b(?:from|join)|[,.])\\s*["'\`[]?${escaped(table)}(?![\\w$])`, 'gi')
    ) ?? []
  ).length > 1;

/**
 * Whether `sql` reads one of these tables through a view that puts several rows of a table behind one name (a `UNION`, a
 * self-join). SQLite names the table under the view for each column, so a cell would be saved to a row of the first one.
 */
export function readsThroughUnclearView(
  sql: string,
  tables: readonly string[],
  views: readonly StoredView[]
): boolean {
  const waiting = [sql];
  const seen = new Set<string>();
  for (let text = waiting.pop(); text !== undefined; text = waiting.pop()) {
    for (const view of views) {
      if (seen.has(view.name) || !mentions(text, view.name)) continue;
      seen.add(view.name);
      if (/\b(?:union|intersect|except)\b/i.test(view.sql)) return true;
      if (tables.some(table => readsTwice(view.sql, table))) return true;
      waiting.push(view.sql);
    }
  }
  return false;
}
