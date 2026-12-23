// ──────────────────────────────────────────────
// SQLite DDL parsing helpers — pure functions, no adapter state.
// Shared by SQLiteAdapter.schema.ts (getColumns, getCheckConstraints),
// SQLiteAdapter.table.ts (createTable, editTable), and the SQLite/D1
// trigger mixins (getTriggers, getTrigger, createTrigger, updateTrigger).
// ──────────────────────────────────────────────

import type {
  ColumnDefinition,
  TableDefinition,
  TriggerDefinition
} from '@shared/types/query.types';
import { tokenize } from '@host/shared/sqlTokenizer';

/**
 * Removes `-- line` and `/* block *​/` comments from a SQL fragment, leaving anything that
 * looks like a comment but sits inside a `'…'` / `"…"` / `` `…` `` literal untouched. Newlines
 * are kept so line structure (and error offsets) survive. Used to clean a stored `CREATE TABLE`
 * body before it is split on commas — SQLite keeps the verbatim DDL, comments and all.
 */
export function stripSqlComments(sql: string): string {
  let out = '';
  let inQuote: string | null = null;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (inQuote) {
      out += ch;
      if (ch === inQuote) {
        // Doubled quote = an escaped quote, still inside the literal.
        if (next === inQuote) {
          out += next;
          i++;
        } else {
          inQuote = null;
        }
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      inQuote = ch;
      out += ch;
      continue;
    }
    if (ch === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      if (i < sql.length) out += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i++; // land on the '/', the loop's i++ steps past it
      continue;
    }
    out += ch;
  }
  return out;
}

/** Splits a comma-separated DDL fragment into top-level items, respecting nested parens/quotes.
 *  `--` / `/* *​/` comments are stripped first so a comment on a column's line can't be folded
 *  into the next column (which used to drop that column's generation expression / CHECK). */
export function splitSqlLines(rawSql: string): string[] {
  const sql = stripSqlComments(rawSql);
  const lines: string[] = [];
  let current = '';
  let depth = 0;
  let inQuotes = false;
  let quoteChar = '';

  for (let i = 0; i < sql.length; i++) {
    const char = sql[i];
    if (inQuotes) {
      if (char === quoteChar) {
        if (i + 1 < sql.length && sql[i + 1] === quoteChar) {
          current += quoteChar + quoteChar;
          i++;
        } else {
          inQuotes = false;
          current += char;
        }
      } else {
        current += char;
      }
    } else {
      if (char === "'" || char === '"' || char === '`') {
        inQuotes = true;
        quoteChar = char;
        current += char;
      } else if (char === '(') {
        depth++;
        current += char;
      } else if (char === ')') {
        depth--;
        current += char;
      } else if (char === ',' && depth === 0) {
        lines.push(current.trim());
        current = '';
      } else {
        current += char;
      }
    }
  }
  if (current.trim()) {
    lines.push(current.trim());
  }
  return lines;
}

/**
 * Isolates the substring between a `CREATE TABLE` statement's outer parens (the column/constraint
 * list), respecting nested parens and quoted strings. Returns '' if no balanced parens are found.
 */
export function extractCreateTableBody(sql: string): string {
  const openParenIndex = sql.indexOf('(');
  if (openParenIndex === -1) return '';

  let closeParenIndex = -1;
  let depth = 0;
  let inQuotes = false;
  let quoteChar = '';

  for (let i = openParenIndex; i < sql.length; i++) {
    const char = sql[i];
    if (inQuotes) {
      if (char === quoteChar) {
        if (i + 1 < sql.length && sql[i + 1] === quoteChar) {
          i++;
        } else {
          inQuotes = false;
        }
      }
    } else {
      if (char === "'" || char === '"' || char === '`') {
        inQuotes = true;
        quoteChar = char;
      } else if (char === '(') {
        depth++;
      } else if (char === ')') {
        depth--;
        if (depth === 0) {
          closeParenIndex = i;
          break;
        }
      }
    }
  }

  if (closeParenIndex === -1) return '';
  return sql.substring(openParenIndex + 1, closeParenIndex);
}

export interface ParsedColumn {
  collation?: string;
  isGenerated?: boolean;
  generationExpression?: string;
  generationType?: 'VIRTUAL' | 'STORED';
  /** The column's declaration carries the `AUTOINCREMENT` keyword (a true `AUTOINCREMENT`
   *  column, distinct from a plain `INTEGER PRIMARY KEY` rowid alias). */
  isAutoIncrement?: boolean;
}

export interface ParsedTriggerPrefix {
  /** The trigger's own name, unquoted (schema qualifier dropped). */
  name?: string;
  /** The table/view the trigger fires on, unquoted (schema qualifier dropped). */
  table?: string;
  timing: 'BEFORE' | 'AFTER' | 'INSTEAD OF';
  event: 'INSERT' | 'UPDATE' | 'DELETE';
  /** Column list from `UPDATE OF col1, col2` — undefined for a bare `UPDATE`. */
  updateOfColumns?: string[];
  /** The `WHEN (...)` guard expression, with one layer of outer parens stripped. */
  whenCondition?: string;
}

/** Strips a single balanced layer of outer parentheses, e.g. `(a AND b)` → `a AND b`. */
export function stripOuterParens(expr: string): string {
  const trimmed = expr.trim();
  if (!trimmed.startsWith('(') || !trimmed.endsWith(')')) return trimmed;
  let depth = 0;
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '(') depth++;
    else if (trimmed[i] === ')') depth--;
    // Depth returns to 0 before the last char → the leading `(` is not the partner of the
    // trailing `)` (e.g. `(a) AND (b)`), so there is no single outer layer to strip.
    if (depth === 0 && i < trimmed.length - 1) return trimmed;
  }
  return depth === 0 ? stripOuterParens(trimmed.slice(1, -1)) : trimmed;
}

/** Unwraps one layer of `"..."`, `[...]`, or `` `...` `` identifier quoting (with `""` unescaped). */
function unquoteIdent(raw: string): string {
  const s = raw.trim();
  if (s.length >= 2) {
    if (s[0] === '"' && s.at(-1) === '"') return s.slice(1, -1).replace(/""/g, '"');
    if (s[0] === '`' && s.at(-1) === '`') return s.slice(1, -1).replace(/``/g, '`');
    if (s[0] === '[' && s.at(-1) === ']') return s.slice(1, -1);
  }
  return s;
}

/**
 * Tokenizes a `CREATE TRIGGER` statement (dropping whitespace/comments) and returns the
 * significant tokens plus the index of the body's `BEGIN`. Using the shared SQL tokenizer —
 * rather than regexes over raw text — means a `BEGIN`, `ON`, or keyword sitting inside a
 * string literal or a quoted identifier is a single opaque token and can't skew the scan.
 */
function triggerTokens(sql: string): {
  toks: Array<{ type: string; value: string; start: number; end: number }>;
  beginIdx: number;
} {
  const toks = tokenize(sql, 'sqlite').filter(t => t.type !== 'whitespace' && t.type !== 'comment');
  const beginIdx = toks.findIndex(t => t.value.toUpperCase() === 'BEGIN');
  return { toks, beginIdx };
}

/**
 * Parses the *declaration* of a `CREATE TRIGGER` statement — the part before the trigger
 * body's `BEGIN` — for its timing / event / `UPDATE OF` columns / `WHEN` guard.
 *
 * The old approach scanned the entire statement text with `/\bINSERT\b/` etc., so a trigger
 * declared `AFTER DELETE` whose body does `INSERT INTO audit …` was misreported as an INSERT
 * trigger, and `INSTEAD OF` was invisible. Walking the token stream — and only the tokens
 * before `BEGIN` — fixes that without tripping on keywords inside literals or identifiers.
 *
 * SQLite trigger grammar:
 *   CREATE [TEMP] TRIGGER [IF NOT EXISTS] [schema.]name
 *     [BEFORE | AFTER | INSTEAD OF] {DELETE | INSERT | UPDATE [OF col-list]}
 *     ON [schema.]table [FOR EACH ROW] [WHEN expr]
 *     BEGIN ... END
 */
export function parseCreateTriggerPrefix(sql: string): ParsedTriggerPrefix {
  const fallback: ParsedTriggerPrefix = { timing: 'AFTER', event: 'INSERT' };
  if (!sql) return fallback;

  const { toks, beginIdx } = triggerTokens(sql);
  const end = beginIdx >= 0 ? beginIdx : toks.length;
  const up = (k: number) => toks[k]?.value.toUpperCase() ?? '';

  let i = toks.findIndex(t => t.value.toUpperCase() === 'TRIGGER');
  if (i < 0) return fallback;
  i++;

  // `CREATE TEMP TRIGGER` puts TEMP *before* TRIGGER, so we've already passed it; only
  // `IF NOT EXISTS` can still sit between TRIGGER and the name.
  if (up(i) === 'IF' && up(i + 1) === 'NOT' && up(i + 2) === 'EXISTS') i += 3;

  // Trigger name: one identifier, or `schema.name` (identifier `.` identifier).
  let name = toks[i] ? unquoteIdent(toks[i].value) : undefined;
  i++;
  if (toks[i]?.value === '.') {
    name = toks[i + 1] ? unquoteIdent(toks[i + 1].value) : name;
    i += 2;
  }

  let timing: ParsedTriggerPrefix['timing'] = 'AFTER';
  if (up(i) === 'BEFORE') {
    timing = 'BEFORE';
    i++;
  } else if (up(i) === 'AFTER') {
    timing = 'AFTER';
    i++;
  } else if (up(i) === 'INSTEAD' && up(i + 1) === 'OF') {
    timing = 'INSTEAD OF';
    i += 2;
  }

  let event: ParsedTriggerPrefix['event'] = 'INSERT';
  let updateOfColumns: string[] | undefined;
  if (up(i) === 'DELETE') {
    event = 'DELETE';
    i++;
  } else if (up(i) === 'INSERT') {
    event = 'INSERT';
    i++;
  } else if (up(i) === 'UPDATE') {
    event = 'UPDATE';
    i++;
    if (up(i) === 'OF') {
      i++;
      const cols: string[] = [];
      while (i < end && up(i) !== 'ON') {
        if (toks[i].value !== ',') cols.push(unquoteIdent(toks[i].value));
        i++;
      }
      if (cols.length > 0) updateOfColumns = cols;
    }
  }

  // `ON [schema.]table`.
  let table: string | undefined;
  while (i < end && up(i) !== 'ON') i++;
  if (up(i) === 'ON') {
    i++;
    table = toks[i] ? unquoteIdent(toks[i].value) : undefined;
    i++;
    if (toks[i]?.value === '.') {
      table = toks[i + 1] ? unquoteIdent(toks[i + 1].value) : table;
      i += 2;
    }
  }

  // The `WHEN` guard, if present, is every token between `WHEN` and `BEGIN`. Slice it from the
  // original text via the token offsets so the expression is byte-exact.
  let whenCondition: string | undefined;
  const whenIdx = toks.findIndex((t, k) => k >= i && k < end && t.value.toUpperCase() === 'WHEN');
  if (whenIdx >= 0) {
    const exprToks = toks.slice(whenIdx + 1, end);
    if (exprToks.length > 0) {
      const raw = sql.slice(exprToks[0].start, exprToks[exprToks.length - 1].end);
      const expr = stripOuterParens(raw);
      if (expr) whenCondition = expr;
    }
  }

  return { name, table, timing, event, updateOfColumns, whenCondition };
}

/**
 * Returns the trigger *action* from a full `CREATE TRIGGER` statement — the `BEGIN … END`
 * block, or the single bare statement for the (valid) `BEGIN`-less form
 * (`… FOR EACH ROW INSERT INTO log …`) — so the editor's structured timing/event/WHEN fields
 * can be re-applied around it. Falls back to the whole string only when neither a `BEGIN` nor
 * the declaration's `ON <table>` can be located.
 */
export function extractTriggerActionBody(sql: string): string {
  const { toks, beginIdx } = triggerTokens(sql);
  if (beginIdx >= 0) return sql.slice(toks[beginIdx].start).trim();

  // No BEGIN — walk the declaration (ON <table> [FOR EACH ROW] [WHEN (expr)]) and take
  // whatever follows as the action statement.
  const up = (k: number) => toks[k]?.value.toUpperCase() ?? '';
  let i = toks.findIndex(t => t.value.toUpperCase() === 'ON');
  if (i < 0) return sql.trim();
  i++; // table name
  i++;
  if (toks[i]?.value === '.') i += 2; // schema.table
  if (up(i) === 'FOR' && up(i + 1) === 'EACH' && up(i + 2) === 'ROW') i += 3;
  if (up(i) === 'WHEN') {
    i++;
    // skip the balanced ( … ) of the WHEN expression
    if (toks[i]?.value === '(') {
      let depth = 0;
      for (; i < toks.length; i++) {
        if (toks[i].value === '(') depth++;
        else if (toks[i].value === ')' && --depth === 0) {
          i++;
          break;
        }
      }
    }
  }
  return toks[i] ? sql.slice(toks[i].start).trim() : sql.trim();
}

/**
 * Assembles a `CREATE TRIGGER` statement from a {@link TriggerDefinition} whose `body` is a
 * bare `BEGIN … END` block. The declaration (timing / event / `UPDATE OF` / `WHEN`) comes from
 * the structured fields; `body` is the action wrapped after `FOR EACH ROW`.
 */
export function buildCreateTriggerSql(definition: TriggerDefinition): string {
  const q = (n: string) => `"${n.replace(/"/g, '""')}"`;
  const eventSql =
    definition.event === 'UPDATE' && definition.updateOfColumns?.length
      ? `UPDATE OF ${definition.updateOfColumns.map(q).join(', ')}`
      : definition.event;
  const whenSql = definition.condition?.trim() ? ` WHEN (${definition.condition.trim()})` : '';
  return (
    `CREATE TRIGGER ${q(definition.name)} ${definition.timing} ${eventSql} ` +
    `ON ${q(definition.table)} FOR EACH ROW${whenSql}\n${definition.body}`
  );
}

/**
 * The `CREATE TRIGGER` statement to run for a create/update from a {@link TriggerDefinition}.
 *
 * - `body` is a bare `BEGIN … END` block (the editor's from-scratch case): wrapped by
 *   {@link buildCreateTriggerSql}.
 * - `body` is a full verbatim `CREATE TRIGGER …` (what `getTrigger` returns) *and its
 *   declaration still matches the structured fields*: run verbatim, preserving the stored
 *   identifier quoting exactly (this is the editTable trigger-replay path).
 * - `body` is a full verbatim `CREATE TRIGGER …` but a Timing / Event / `WHEN` / `UPDATE OF` /
 *   name / table field was changed in the editor: the declaration is *rebuilt* from the
 *   structured fields around the verbatim `BEGIN … END` action, so the edit isn't silently
 *   dropped just because the stored text starts with `CREATE`.
 * - the action can't be isolated (no `BEGIN`): run as-is.
 */
export function resolveTriggerDdl(definition: TriggerDefinition): string {
  const raw = definition.body.trim();
  if (!raw.toUpperCase().startsWith('CREATE')) {
    return buildCreateTriggerSql(definition);
  }
  const action = extractTriggerActionBody(raw);
  if (!/^BEGIN\b/i.test(action)) return raw;

  const parsed = parseCreateTriggerPrefix(raw);
  const sameList = (a?: string[], b?: string[]) =>
    JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const declarationUnchanged =
    parsed.name === definition.name &&
    parsed.table === definition.table &&
    parsed.timing === definition.timing &&
    parsed.event === definition.event &&
    (parsed.whenCondition ?? '') === (definition.condition ?? '') &&
    sameList(parsed.updateOfColumns, definition.updateOfColumns);

  return declarationUnchanged ? raw : buildCreateTriggerSql({ ...definition, body: action });
}

export interface ParsedCreateIndex {
  /** Key column names / expressions in order, as written. */
  columns: string[];
  /** Descending flag per column, aligned with {@link columns}. */
  descending: boolean[];
  /** The `WHERE` predicate of a partial index (bare, `WHERE` keyword + outer parens stripped). */
  predicate?: string;
}

/**
 * Parses a stored `CREATE INDEX` statement (`sqlite_master.sql`) for its column/expression list
 * (with per-column `DESC`) and the optional partial-index `WHERE` predicate — neither of which
 * `PRAGMA index_info` / `index_xinfo` fully expose (expression columns come back nameless).
 */
export function parseCreateIndex(sql: string): ParsedCreateIndex {
  const empty: ParsedCreateIndex = { columns: [], descending: [] };
  if (!sql) return empty;

  const body = extractCreateTableBody(sql); // first balanced parens = the key list
  if (!body) return empty;
  // Locate that first balanced-paren group by scanning (quote/paren aware) rather than
  // `sql.indexOf(body)`, which can land on a `body`-shaped substring in the index/table name.
  const openIdx = sql.indexOf('(');
  let depth = 0;
  let closeIdx = -1;
  let inQ: string | null = null;
  for (let i = openIdx; i < sql.length; i++) {
    const ch = sql[i];
    if (inQ) {
      if (ch === inQ) inQ = ch === '"' && sql[i + 1] === '"' ? (i++, inQ) : null;
    } else if (ch === '"' || ch === "'" || ch === '`') inQ = ch;
    else if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) {
      closeIdx = i;
      break;
    }
  }

  const columns: string[] = [];
  const descending: boolean[] = [];
  for (const raw of splitSqlLines(body)) {
    let item = raw.trim();
    if (!item) continue;
    // Strip a trailing `COLLATE x` and `ASC`/`DESC`, record the direction.
    let desc = false;
    const dirMatch = item.match(/\s+(ASC|DESC)\s*$/i);
    if (dirMatch) {
      desc = dirMatch[1].toUpperCase() === 'DESC';
      item = item.slice(0, dirMatch.index).trim();
    }
    item = item.replace(/\s+COLLATE\s+["`\[]?\w+["`\]]?\s*$/i, '').trim();
    columns.push(item.replace(/^["`[]|["`\]]$/g, ''));
    descending.push(desc);
  }

  // Anything after the closing paren of the key list — look for a WHERE predicate.
  const tail = closeIdx >= 0 ? sql.slice(closeIdx + 1) : '';
  const whenMatch = tail.match(/^\s*WHERE\s+([\s\S]+?)\s*;?\s*$/i);
  const predicate = whenMatch ? stripOuterParens(whenMatch[1]) : undefined;

  return { columns, descending, predicate: predicate || undefined };
}

export function parseSQLiteDDLColumns(sql: string): Record<string, ParsedColumn> {
  const result: Record<string, ParsedColumn> = {};
  if (!sql) return result;

  const body = extractCreateTableBody(sql);
  if (!body) return result;

  const lines = splitSqlLines(body);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (/^(?:CONSTRAINT|PRIMARY\s+KEY|FOREIGN\s+KEY|CHECK|UNIQUE)\b/i.test(trimmed)) {
      continue;
    }

    let colName = '';
    let remaining = trimmed;

    if (trimmed.startsWith('"')) {
      const nextQuote = trimmed.indexOf('"', 1);
      if (nextQuote !== -1) {
        colName = trimmed.substring(1, nextQuote);
        remaining = trimmed.substring(nextQuote + 1).trim();
      }
    } else if (trimmed.startsWith('[')) {
      const nextBracket = trimmed.indexOf(']', 1);
      if (nextBracket !== -1) {
        colName = trimmed.substring(1, nextBracket);
        remaining = trimmed.substring(nextBracket + 1).trim();
      }
    } else if (trimmed.startsWith('`')) {
      const nextBacktick = trimmed.indexOf('`', 1);
      if (nextBacktick !== -1) {
        colName = trimmed.substring(1, nextBacktick);
        remaining = trimmed.substring(nextBacktick + 1).trim();
      }
    } else {
      const firstSpace = trimmed.indexOf(' ');
      if (firstSpace !== -1) {
        colName = trimmed.substring(0, firstSpace);
        remaining = trimmed.substring(firstSpace + 1).trim();
      } else {
        colName = trimmed;
        remaining = '';
      }
    }

    if (!colName) continue;

    const collationMatch = remaining.match(/COLLATE\s+["`\[]?(\w+)["`\]]?/i);
    const collation = collationMatch ? collationMatch[1] : undefined;

    const generatedMatch = remaining.match(
      /(?:GENERATED\s+ALWAYS\s+)?AS\s*\(([\s\S]*)\)(?:\s*(VIRTUAL|STORED))?/i
    );
    const isGenerated = !!generatedMatch;
    let generationExpression = undefined;
    let generationType: 'VIRTUAL' | 'STORED' | undefined = undefined;

    if (generatedMatch) {
      generationExpression = generatedMatch[1].trim();
      generationType = generatedMatch[2]?.toUpperCase() === 'STORED' ? 'STORED' : 'VIRTUAL';
    }

    const isAutoIncrement = /\bAUTOINCREMENT\b/i.test(remaining);

    result[colName] = {
      collation,
      isGenerated,
      generationExpression,
      generationType,
      isAutoIncrement
    };
  }

  return result;
}

export interface BuildColumnDDLOptions {
  /** Emit an inline `PRIMARY KEY` (and, where valid, `AUTOINCREMENT`) on this column.
   *  Set false for a composite PK — the key then comes from {@link buildPrimaryKeyLine}
   *  as a table constraint (SQLite rejects `PRIMARY KEY` on more than one column inline). */
  inlinePrimaryKey?: boolean;
  /** The table is `WITHOUT ROWID` — `AUTOINCREMENT` is forbidden there, so it's dropped. */
  withoutRowid?: boolean;
}

export function buildColumnDDL(col: ColumnDefinition, opts?: BuildColumnDDLOptions): string {
  const emitInlinePk = (opts?.inlinePrimaryKey ?? true) && col.isPrimaryKey;

  // Preserve a documented length modifier (`VARCHAR(120)`), but never double it — the loaded
  // type string often already carries `(…)` (from `PRAGMA table_xinfo`).
  const typeStr = (col.type || 'TEXT').trim();
  const typeWithLen = col.length && !typeStr.includes('(') ? `${typeStr}(${col.length})` : typeStr;

  const parts: string[] = [`"${col.name}" ${typeWithLen}`];
  if (col.collation) {
    parts.push(`COLLATE ${col.collation}`);
  }

  if (col.isGenerated && col.generationExpression) {
    parts.push(
      `GENERATED ALWAYS AS (${col.generationExpression}) ${col.generationType || 'VIRTUAL'}`
    );
    if (!col.nullable) parts.push('NOT NULL');
  } else {
    if (emitInlinePk) {
      parts.push('PRIMARY KEY');
      if (col.isAutoIncrement && !opts?.withoutRowid) parts.push('AUTOINCREMENT');
    }
    // A table-level `PRIMARY KEY (…)` constraint does NOT imply NOT NULL in a rowid table,
    // so a composite-PK column must still carry its own NOT NULL.
    if (!col.nullable && !emitInlinePk) parts.push('NOT NULL');
    if (col.defaultValue !== undefined && col.defaultValue !== null && col.defaultValue !== '') {
      parts.push(`DEFAULT ${col.defaultValue}`);
    }
    // A member of a (single- or multi-column) PK is never separately UNIQUE — schema
    // introspection marks composite-PK columns `isUnique: true` (from `pk > 0`), which would
    // otherwise put a spurious per-column UNIQUE on each half of the composite key.
    if (col.isUnique && !col.isPrimaryKey) parts.push('UNIQUE');
  }
  return parts.join(' ');
}

/**
 * The table-level `PRIMARY KEY ("a", "b")` constraint line for a **composite** primary key,
 * or `null` for a single-column (or no) PK — that case stays inline on the column
 * ({@link buildColumnDDL}). Callers pass `{ inlinePrimaryKey: false }` to `buildColumnDDL` for
 * every column when this returns non-null.
 */
export function buildPrimaryKeyLine(definition: TableDefinition): string | null {
  const pkCols = definition.columns.filter(c => c.isPrimaryKey);
  if (pkCols.length < 2) return null;
  return `PRIMARY KEY (${pkCols.map(c => `"${c.name}"`).join(', ')})`;
}

/**
 * The column-definition lines for a `CREATE TABLE`, plus a table-level `PRIMARY KEY (…)` line
 * when the key is composite. Callers append FK/CHECK constraint lines after these.
 */
export function buildTableColumnLines(definition: TableDefinition): string[] {
  const pkLine = buildPrimaryKeyLine(definition);
  const inlinePrimaryKey = pkLine === null;
  const withoutRowid = !!definition.withoutRowid;
  const lines = definition.columns.map(c => buildColumnDDL(c, { inlinePrimaryKey, withoutRowid }));
  return pkLine ? [...lines, pkLine] : lines;
}

/**
 * The table-option suffix that follows the closing `)` of a `CREATE TABLE` — `WITHOUT ROWID`
 * and/or `STRICT`, comma-separated. Returns `''` when neither applies. Shared by the SQLite
 * and D1 adapters (D1 is SQLite under the hood).
 */
export function buildTableOptions(definition: TableDefinition): string {
  const opts: string[] = [];
  if (definition.withoutRowid) opts.push('WITHOUT ROWID');
  if (definition.strict) opts.push('STRICT');
  return opts.length > 0 ? ` ${opts.join(', ')}` : '';
}
