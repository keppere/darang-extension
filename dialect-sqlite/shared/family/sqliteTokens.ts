// ──────────────────────────────────────────────
// SQLite lexical scanner, quoting, default formatting, and token-aware SQL rewriting.
// Pure, process-neutral helpers shared by SQLite and D1.
// ──────────────────────────────────────────────

export type SqliteTokenKind =
  'word' | 'ident' | 'string' | 'number' | 'punct' | 'op' | 'comment' | 'ws';

export interface SqliteToken {
  kind: SqliteTokenKind;
  value: string;
  start: number;
  end: number;
}

export function quoteSqliteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export function quoteSqliteString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function unquoteSqliteIdent(raw: string): string {
  const s = raw.trim();
  if (s.length >= 2) {
    if (s[0] === '"' && s.at(-1) === '"') return s.slice(1, -1).replace(/""/g, '"');
    if (s[0] === '`' && s.at(-1) === '`') return s.slice(1, -1).replace(/``/g, '`');
    if (s[0] === '[' && s.at(-1) === ']') return s.slice(1, -1);
  }
  return s;
}

function isWordStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code >= 128;
}

function isWordCont(code: number): boolean {
  return isWordStart(code) || (code >= 48 && code <= 57) || code === 36;
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isWs(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

function scanQuoted(sql: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < sql.length) {
    if (sql[i] === quote) {
      if (sql[i + 1] === quote) i += 2;
      else return i + 1;
    } else {
      i++;
    }
  }
  return i;
}

function scanNumber(sql: string, start: number): number {
  const len = sql.length;
  let i = start;
  if (sql[i] === '0' && (sql[i + 1] === 'x' || sql[i + 1] === 'X')) {
    i += 2;
    while (i < len && /[0-9a-fA-F]/.test(sql[i])) i++;
    return i;
  }
  let hasDot = sql[i] === '.';
  i++;
  while (i < len) {
    const c = sql.charCodeAt(i);
    if (isDigit(c)) {
      i++;
    } else if (sql[i] === '.' && !hasDot) {
      hasDot = true;
      i++;
    } else {
      break;
    }
  }
  if ((sql[i] === 'e' || sql[i] === 'E') && i + 1 < len) {
    let j = i + 1;
    if (sql[j] === '+' || sql[j] === '-') j++;
    if (j < len && isDigit(sql.charCodeAt(j))) {
      i = j + 1;
      while (i < len && isDigit(sql.charCodeAt(i))) i++;
    }
  }
  return i;
}

/** Lexes SQLite SQL honoring double quotes, backticks, brackets, strings, blobs, and comments. */
export function scanSqliteTokens(sql: string): SqliteToken[] {
  const out: SqliteToken[] = [];
  const len = sql.length;
  let i = 0;

  while (i < len) {
    const ch = sql[i];
    const code = sql.charCodeAt(i);
    const next = sql[i + 1];

    if (isWs(code)) {
      const start = i;
      while (i < len && isWs(sql.charCodeAt(i))) i++;
      out.push({ kind: 'ws', value: sql.slice(start, i), start, end: i });
      continue;
    }
    if (ch === '-' && next === '-') {
      const start = i;
      i += 2;
      while (i < len && sql[i] !== '\n') i++;
      out.push({ kind: 'comment', value: sql.slice(start, i), start, end: i });
      continue;
    }
    if (ch === '/' && next === '*') {
      const start = i;
      i += 2;
      while (i < len && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      if (i < len) i += 2;
      out.push({ kind: 'comment', value: sql.slice(start, i), start, end: i });
      continue;
    }
    if (ch === "'" || ((ch === 'x' || ch === 'X') && next === "'")) {
      const start = i;
      i = scanQuoted(sql, ch === "'" ? i : i + 1, "'");
      out.push({ kind: 'string', value: sql.slice(start, i), start, end: i });
      continue;
    }
    if (ch === '"' || ch === '`') {
      const start = i;
      i = scanQuoted(sql, i, ch);
      out.push({ kind: 'ident', value: sql.slice(start, i), start, end: i });
      continue;
    }
    if (ch === '[') {
      const start = i;
      i++;
      while (i < len && sql[i] !== ']') i++;
      if (i < len) i++;
      out.push({ kind: 'ident', value: sql.slice(start, i), start, end: i });
      continue;
    }
    if (isDigit(code) || (ch === '.' && i + 1 < len && isDigit(sql.charCodeAt(i + 1)))) {
      const start = i;
      i = scanNumber(sql, i);
      out.push({ kind: 'number', value: sql.slice(start, i), start, end: i });
      continue;
    }
    if (isWordStart(code)) {
      const start = i;
      i++;
      while (i < len && isWordCont(sql.charCodeAt(i))) i++;
      out.push({ kind: 'word', value: sql.slice(start, i), start, end: i });
      continue;
    }
    if (ch === '(' || ch === ')' || ch === ',' || ch === ';' || ch === '.') {
      out.push({ kind: 'punct', value: ch, start: i, end: i + 1 });
      i++;
      continue;
    }
    out.push({ kind: 'op', value: ch, start: i, end: i + 1 });
    i++;
  }
  return out;
}

export function significantTokens(tokens: SqliteToken[]): SqliteToken[] {
  return tokens.filter(t => t.kind !== 'ws' && t.kind !== 'comment');
}

export function kw(tok: SqliteToken | undefined): string {
  return tok?.kind === 'word' ? tok.value.toUpperCase() : '';
}

export function isIdentOrWord(tok: SqliteToken | undefined): boolean {
  return tok?.kind === 'word' || tok?.kind === 'ident';
}

/** Finds the index of the matching `)` for the `(` at `openIdx` in a significant-token list. */
export function findMatchingParen(toks: SqliteToken[], openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < toks.length; i++) {
    if (toks[i].kind === 'punct') {
      if (toks[i].value === '(') depth++;
      else if (toks[i].value === ')' && --depth === 0) return i;
    }
  }
  return -1;
}

export function splitTopLevelTokenRanges(
  toks: SqliteToken[],
  from: number,
  to: number
): Array<{ startIdx: number; endIdx: number }> {
  const ranges: Array<{ startIdx: number; endIdx: number }> = [];
  let depth = 0;
  let startIdx = from;
  for (let i = from; i < to; i++) {
    if (toks[i].kind === 'punct') {
      if (toks[i].value === '(') depth++;
      else if (toks[i].value === ')') depth--;
      else if (toks[i].value === ',' && depth === 0) {
        if (i > startIdx) ranges.push({ startIdx, endIdx: i });
        startIdx = i + 1;
      }
    }
  }
  if (to > startIdx) ranges.push({ startIdx, endIdx: to });
  return ranges;
}

const LITERAL_DEFAULT_KEYWORDS = new Set([
  'NULL',
  'TRUE',
  'FALSE',
  'CURRENT_TIME',
  'CURRENT_DATE',
  'CURRENT_TIMESTAMP'
]);

const CONSTANT_DEFAULT_KEYWORDS = new Set(['NULL', 'TRUE', 'FALSE']);

function isSingleOuterParen(toks: SqliteToken[]): boolean {
  return (
    toks.length >= 2 &&
    toks[0].value === '(' &&
    toks[toks.length - 1].value === ')' &&
    findMatchingParen(toks, 0) === toks.length - 1
  );
}

function isSignedNumber(toks: SqliteToken[]): boolean {
  return (
    toks.length === 2 &&
    toks[0].kind === 'op' &&
    (toks[0].value === '+' || toks[0].value === '-') &&
    toks[1].kind === 'number'
  );
}

function isLiteralDefaultTokens(toks: SqliteToken[]): boolean {
  if (toks.length === 1) {
    const t = toks[0];
    if (t.kind === 'number' || t.kind === 'string') return true;
    if (t.kind === 'word' && LITERAL_DEFAULT_KEYWORDS.has(t.value.toUpperCase())) return true;
  }
  return isSignedNumber(toks);
}

/** True when `raw` is a constant default accepted by SQLite's `ALTER TABLE ... ADD COLUMN`. */
export function isSqliteConstantDefault(raw: string): boolean {
  const toks = significantTokens(scanSqliteTokens(raw.trim()));
  if (toks.length === 1) {
    const t = toks[0];
    if (t.kind === 'number' || t.kind === 'string') return true;
    if (t.kind === 'word' && CONSTANT_DEFAULT_KEYWORDS.has(t.value.toUpperCase())) return true;
  }
  return isSignedNumber(toks);
}

/** Formats a default value for SQLite DDL, wrapping non-literal expressions in `(...)`. */
export function formatSqliteDefault(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const toks = significantTokens(scanSqliteTokens(trimmed));
  if (toks.length === 0) return trimmed;
  if (isLiteralDefaultTokens(toks) || isSingleOuterParen(toks)) return trimmed;
  return `(${trimmed})`;
}

export function normalizeSqliteDefault(raw?: string | null): string {
  if (raw === undefined || raw === null) return '';
  const trimmed = raw.trim();
  return trimmed ? formatSqliteDefault(trimmed) : '';
}

// ── Token-aware SQL inspection & rewriting ────

const SQLITE_EXPR_KEYWORDS = new Set([
  'AND',
  'AS',
  'ASC',
  'BETWEEN',
  'CASE',
  'CAST',
  'COLLATE',
  'DESC',
  'ELSE',
  'END',
  'ESCAPE',
  'FALSE',
  'GLOB',
  'IN',
  'IS',
  'ISNULL',
  'LIKE',
  'NOT',
  'NOTNULL',
  'NULL',
  'OR',
  'REGEXP',
  'THEN',
  'TRUE',
  'WHEN',
  'WHERE'
]);

function isKeywordWord(tok: SqliteToken): boolean {
  return tok.kind === 'word' && SQLITE_EXPR_KEYWORDS.has(tok.value.toUpperCase());
}

/** Applies non-overlapping span edits from right to left. */
export function applySpanEdits(
  sql: string,
  edits: Array<{ start: number; end: number; replacement: string }>
): string {
  if (edits.length === 0) return sql;
  const sorted = [...edits].sort((a, b) => b.start - a.start);
  let out = sql;
  for (const e of sorted) {
    out = out.slice(0, e.start) + e.replacement + out.slice(e.end);
  }
  return out;
}

/** True when a tokenized SQL fragment mentions `colName` (case-insensitive) as an identifier. */
export function expressionMentionsColumn(sql: string, colName: string): boolean {
  const target = colName.toLowerCase();
  const toks = significantTokens(scanSqliteTokens(sql));
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (!isIdentOrWord(t) || isKeywordWord(t)) continue;
    if (kw(toks[i - 1]) === 'COLLATE') continue;
    if (t.kind === 'word' && toks[i + 1]?.kind === 'punct' && toks[i + 1].value === '(') continue;
    if (unquoteSqliteIdent(t.value).toLowerCase() === target) return true;
  }
  return false;
}

/** Rewrites matching column identifiers in a SQL expression (skipping literals, comments, COLLATE). */
export function rewriteExprIdentifiers(sql: string, renames: Map<string, string>): string {
  if (renames.size === 0) return sql;
  const lowerRenames = new Map<string, string>();
  for (const [oldName, newName] of renames) {
    lowerRenames.set(oldName.toLowerCase(), newName);
  }
  const toks = significantTokens(scanSqliteTokens(sql));
  const edits: Array<{ start: number; end: number; replacement: string }> = [];

  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (!isIdentOrWord(t) || isKeywordWord(t)) continue;
    if (kw(toks[i - 1]) === 'COLLATE') continue;
    if (t.kind === 'word' && toks[i + 1]?.kind === 'punct' && toks[i + 1].value === '(') continue;
    const replacement = lowerRenames.get(unquoteSqliteIdent(t.value).toLowerCase());
    if (replacement !== undefined) {
      edits.push({ start: t.start, end: t.end, replacement: quoteSqliteIdent(replacement) });
    }
  }
  return applySpanEdits(sql, edits);
}

/** Injects `"schema".` before the index or trigger name in a verbatim `CREATE` statement if absent. */
export function injectSchemaQualifier(
  sql: string,
  kind: 'index' | 'trigger',
  schema?: string
): string {
  if (!schema || schema === 'main') return sql;
  const toks = significantTokens(scanSqliteTokens(sql));
  const targetKw = kind === 'index' ? 'INDEX' : 'TRIGGER';
  let i = toks.findIndex(t => kw(t) === targetKw);
  if (i === -1) return sql;
  i++;
  if (kw(toks[i]) === 'IF' && kw(toks[i + 1]) === 'NOT' && kw(toks[i + 2]) === 'EXISTS') {
    i += 3;
  }
  if (!toks[i]) return sql;
  if (toks[i + 1]?.kind === 'punct' && toks[i + 1].value === '.') return sql;
  return sql.slice(0, toks[i].start) + `${quoteSqliteIdent(schema)}.` + sql.slice(toks[i].start);
}

/** Rewrites a verbatim `CREATE [UNIQUE] INDEX` statement for a table/column rename or attached schema. */
export function rewriteIndexSql(
  sql: string,
  opts: { newTable?: string; columnRenames?: Map<string, string>; schema?: string }
): string {
  const toks = significantTokens(scanSqliteTokens(sql));
  const edits: Array<{ start: number; end: number; replacement: string }> = [];

  const onIdx = toks.findIndex(t => kw(t) === 'ON');
  if (onIdx !== -1 && toks[onIdx + 1]) {
    if (opts.newTable) {
      edits.push({
        start: toks[onIdx + 1].start,
        end: toks[onIdx + 1].end,
        replacement: quoteSqliteIdent(opts.newTable)
      });
    }
    const openIdx = onIdx + 2;
    if (toks[openIdx]?.value === '(' && opts.columnRenames && opts.columnRenames.size > 0) {
      const rest = sql.slice(toks[openIdx].start);
      const rewritten = rewriteExprIdentifiers(rest, opts.columnRenames);
      if (rewritten !== rest) {
        edits.push({ start: toks[openIdx].start, end: sql.length, replacement: rewritten });
      }
    }
  }
  return injectSchemaQualifier(applySpanEdits(sql, edits), 'index', opts.schema);
}

/** Checks if a verbatim `CREATE INDEX` SQL statement references `colName` in its key list or WHERE. */
export function indexSqlMentionsColumn(sql: string, colName: string): boolean {
  const toks = significantTokens(scanSqliteTokens(sql));
  const onIdx = toks.findIndex(t => kw(t) === 'ON');
  if (onIdx === -1) return false;
  const openIdx = toks.findIndex((t, idx) => idx > onIdx && t.kind === 'punct' && t.value === '(');
  if (openIdx === -1) return false;
  return expressionMentionsColumn(sql.slice(toks[openIdx].start), colName);
}
