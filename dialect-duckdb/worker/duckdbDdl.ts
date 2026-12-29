// ──────────────────────────────────────────────
// duckdbDdl — reads the pieces of stored DDL that the catalog functions only offer as text:
// the body of a view and the column list of an index (`duckdb_views().sql`, `duckdb_indexes().sql`).
// ──────────────────────────────────────────────

/** Splits on commas that are not inside quotes or parentheses. */
export function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: '"' | "'" | null = null;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) {
        if (text[i + 1] === quote) i++;
        else quote = null;
      }
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map(p => p.trim()).filter(Boolean);
}

/** The text between the first `(` and its matching `)`, or null. */
function parenthesised(text: string, from = 0): string | null {
  const open = text.indexOf('(', from);
  if (open < 0) return null;
  let depth = 0;
  let quote: '"' | "'" | null = null;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) {
        if (text[i + 1] === quote) i++;
        else quote = null;
      }
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return text.slice(open + 1, i);
  }
  return null;
}

const QUOTED_IDENT = /^"((?:[^"]|"")+)"$/;
const BARE_IDENT = /^[A-Za-z_][A-Za-z0-9_$]*$/;

export interface ParsedIndexColumns {
  /** A column name, or the text of an expression. */
  columns: string[];
  /** Aligned with `columns`: true where the entry is an expression, not a column. */
  expressions: boolean[];
}

/** `CREATE UNIQUE INDEX ix ON s.t(a, lower(b));` → `a` and the expression `lower(b)`. */
export function parseIndexColumns(sql: string | null | undefined): ParsedIndexColumns {
  const empty: ParsedIndexColumns = { columns: [], expressions: [] };
  if (!sql) return empty;
  // Start after ON so a parenthesis in the index name can't be mistaken for the column list.
  const on = /\bON\b/i.exec(sql);
  const inner = parenthesised(sql, on ? on.index : 0);
  if (inner === null) return empty;
  const columns: string[] = [];
  const expressions: boolean[] = [];
  for (const item of splitTopLevel(inner)) {
    const quoted = QUOTED_IDENT.exec(item);
    if (quoted) {
      columns.push(quoted[1].replace(/""/g, '"'));
      expressions.push(false);
    } else if (BARE_IDENT.test(item)) {
      columns.push(item);
      expressions.push(false);
    } else {
      columns.push(item);
      expressions.push(true);
    }
  }
  return { columns, expressions };
}

const VIEW_NAME =
  /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMP(?:ORARY)?\s+)?VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"(?:[^"]|"")*"|[^\s(".]+)(?:\.(?:"(?:[^"]|"")*"|[^\s(".]+))*\s*/i;

export interface StoredView {
  /** The `SELECT …`. */
  body: string;
  /** The column list as it is written: `a, "b c"` of `CREATE VIEW v (a, "b c") AS …`. */
  columns?: string;
}

/** The parts of a view as DuckDB stores it: `CREATE VIEW s.v AS SELECT …;`, with a column list or without. */
export function parseStoredView(sql: string | null | undefined): StoredView {
  if (!sql) return { body: '' };
  const [head] = VIEW_NAME.exec(sql) ?? [];
  const rest = head ? sql.slice(head.length) : '';
  const columns = rest.startsWith('(') ? (parenthesised(rest) ?? undefined) : undefined;
  const definition = columns === undefined ? rest : rest.slice(columns.length + 2);
  const body = /^\s*AS\s+([\s\S]*)$/i.exec(definition)?.[1] ?? sql;
  return { body: body.trim().replace(/\s*;$/, ''), columns };
}

/** The columns of a stored `CREATE TABLE` that have a collation. No catalog function lists it. */
export function parseCollations(sql: string | null | undefined): Map<string, string> {
  const items = splitTopLevel(parenthesised(sql ?? '') ?? '');
  const collations = items.map((item): [string, string] | null => {
    const [, column, collation] =
      /^("(?:[^"]|"")+"|[^\s"]+)\s+VARCHAR\s+COLLATE\s+("(?:[^"]|"")+"|[^\s"]+)/i.exec(item) ?? [];
    return column ? [unquote(column), unquote(collation)] : null;
  });
  return new Map(collations.filter(entry => entry !== null));
}

const unquote = (name: string) =>
  name.startsWith('"') ? name.slice(1, -1).replaceAll('""', '"') : name;

/** DuckDB reports `a + 1` of an INTEGER column as `CAST((a + 1) AS INTEGER)`; written back, it would wrap that once more. */
export function withoutOwnCast(expression: string, type: string): string {
  const inner = /^CAST\(/i.test(expression) ? parenthesised(expression) : null;
  const suffix = ` AS ${type}`;
  return inner !== null &&
    inner.length + 'CAST()'.length === expression.length &&
    inner.endsWith(suffix)
    ? inner.slice(0, -suffix.length)
    : expression;
}

/**
 * The (schema, table) a foreign key points at, from its `constraint_text` (`FOREIGN KEY (pid) REFERENCES s1.p(id)`),
 * because `duckdb_constraints().referenced_table` carries the table name alone.
 */
export function parseReferencedTable(
  constraintText: string | null | undefined
): { schema?: string; table: string } | null {
  if (!constraintText) return null;
  const m =
    /REFERENCES\s+((?:"(?:[^"]|"")*"|[^\s.(]+)(?:\s*\.\s*(?:"(?:[^"]|"")*"|[^\s.(]+))*)\s*\(/i.exec(
      constraintText
    );
  if (!m) return null;
  const parts = [...m[1].matchAll(/"((?:[^"]|"")*)"|([^\s."]+)/g)].map(p =>
    p[1] !== undefined ? p[1].replace(/""/g, '"') : p[2]
  );
  if (parts.length === 0) return null;
  const table = parts[parts.length - 1];
  const schema = parts.length >= 2 ? parts[parts.length - 2] : undefined;
  return schema ? { schema, table } : { table };
}
