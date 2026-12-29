import type { SqlSyntaxCapabilities } from '@shared/extension-api/dialects/sqlSyntax';
import type { DialectId } from '@shared/types/connection.types';
import { tokenize } from './tokenizer';
import {
  blockCommentOptions,
  isExecutableComment,
  skipBlockComment,
  type BlockCommentOptions
} from './blockComment';
import { commentOutCliCommands } from './cliHelpers';
import { getSqlSyntaxCapabilities } from '@core/dialects/sql-syntax/registry';
import { FALLBACK_DIALECT } from '@shared/utils/fallbackDialect';

export interface StatementRange {
  text: string;
  /** Character offset of the statement's first character within the source string. */
  start: number;
  end: number;
  count?: number;
  /** T-SQL cursor runs only: where the `GO` batch holding this statement starts, so a caller can look at what came before it. */
  batchStart?: number;
}

export interface GoBatch {
  text: string;
  rawText: string;
  start: number;
  end: number;
  /** Offset where the batch's own text stops: `end` runs on to the end of the `GO` line, this does not. */
  bodyEnd: number;
  count: number;
}

export interface GoScanOptions {
  streaming?: boolean;
  /** Comments out a CLI meta-command line (`sqlcmd`'s `:setvar`, `!!`…); returns the line
   *  unchanged when it isn't one. Applied only to lines that start outside a literal or comment,
   *  and only to batch text — `start`/`end` stay offsets into the original `sql`. */
  stripLine?: (line: string) => string;
}

export interface GoScanResult {
  batches: GoBatch[];
  leftover: string;
}

/**
 * Scans `sql` for T-SQL `GO` batch separators.
 * A line containing `GO`, optionally `GO <count>`, optionally trailed by `-- comment`,
 * outside string literals and block comments, delimits batches.
 */
export function scanGoBatches(sql: string, options?: GoScanOptions): GoScanResult {
  const len = sql.length;
  const batches: GoBatch[] = [];
  let i = 0;
  let batchStart = 0;
  // Whether the current batch holds anything besides whitespace and comments. A comment-only
  // batch is dropped, as `finalizeStatement` does on the streaming side.
  let hasCode = false;
  // Line rewrites from `stripLine`, in ascending order of `start`.
  const edits: { start: number; end: number; text: string }[] = [];

  const editedSlice = (from: number, to: number): string => {
    let out = '';
    let pos = from;
    for (const e of edits) {
      if (e.start < from || e.start >= to) continue;
      out += sql.slice(pos, e.start) + e.text;
      pos = e.end;
    }
    return out + sql.slice(pos, to);
  };

  const pushBatch = (from: number, to: number, end: number, count: number) => {
    if (!hasCode) return;
    const original = sql.slice(from, to);
    const rawText = editedSlice(from, to);
    const text = rawText.trim();
    if (!text) return;
    const start = from + (original.length - original.trimStart().length);
    batches.push({ text, rawText, start, end, bodyEnd: to, count });
  };

  while (i < len) {
    const ch = sql[i];
    const next = sql[i + 1];

    // Single-quote string: '...' or N'...' (escaped with '', no backslash escape)
    const isUnicode = (ch === 'N' || ch === 'n') && next === "'";
    if (ch === "'" || isUnicode) {
      hasCode = true;
      i += isUnicode ? 2 : 1;
      let closed = false;
      while (i < len) {
        if (sql[i] === "'" && sql[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          i++;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed && options?.streaming) {
        return { batches, leftover: sql.slice(batchStart) };
      }
      continue;
    }

    // Bracket-quoted identifier: [...] (escaped with ]])
    if (ch === '[') {
      hasCode = true;
      i++;
      let closed = false;
      while (i < len) {
        if (sql[i] === ']' && sql[i + 1] === ']') {
          i += 2;
          continue;
        }
        if (sql[i] === ']') {
          i++;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed && options?.streaming) {
        return { batches, leftover: sql.slice(batchStart) };
      }
      continue;
    }

    // Double-quoted identifier: "..." (escaped with "")
    if (ch === '"') {
      hasCode = true;
      i++;
      let closed = false;
      while (i < len) {
        if (sql[i] === '"' && sql[i + 1] === '"') {
          i += 2;
          continue;
        }
        if (sql[i] === '"') {
          i++;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed && options?.streaming) {
        return { batches, leftover: sql.slice(batchStart) };
      }
      continue;
    }

    // Line comment: -- ...
    if (ch === '-' && next === '-') {
      while (i < len && sql[i] !== '\n') i++;
      continue;
    }

    // Block comment: /* ... */ (supports nesting)
    if (ch === '/' && next === '*') {
      i += 2;
      let depth = 1;
      let closed = false;
      while (i < len) {
        if (sql[i] === '*' && sql[i + 1] === '/') {
          i += 2;
          if (--depth === 0) {
            closed = true;
            break;
          }
          continue;
        }
        if (sql[i] === '/' && sql[i + 1] === '*') {
          depth++;
          i += 2;
          continue;
        }
        i++;
      }
      if (!closed && options?.streaming) {
        return { batches, leftover: sql.slice(batchStart) };
      }
      continue;
    }

    // Check if we are at the start of a line
    const isLineStart = i === 0 || sql[i - 1] === '\n' || sql[i - 1] === '\r';
    if (isLineStart) {
      const rest = sql.slice(i);
      const match = rest.match(
        /^[ \t]*(?:go)\b([ \t]+[0-9]+)?(?:[ \t]*--[^\r\n]*)?[ \t]*(?:\r?\n|$)/i
      );
      if (match) {
        const goLineLen = match[0].length;
        const count = match[1] ? parseInt(match[1].trim(), 10) : 1;
        const repeatCount = isNaN(count) || count < 1 ? 1 : count;
        // The range ends with the GO line's text, not its newline: `getActiveStatement` matches
        // inclusively, and the next line's first column belongs to the next batch.
        const goLineEnd = i + match[0].replace(/\r?\n$/, '').length;
        pushBatch(batchStart, i, goLineEnd, repeatCount);

        i += goLineLen;
        batchStart = i;
        hasCode = false;
        continue;
      }

      // A CLI meta-command line is commented out, so the rest of it is skipped like a line comment
      // (an unbalanced quote in `:r it's.sql` must not open a string).
      if (options?.stripLine) {
        const nl = sql.indexOf('\n', i);
        const eol = nl === -1 ? len : nl;
        const line = sql.slice(i, eol);
        const stripped = options.stripLine(line);
        if (stripped !== line) {
          edits.push({ start: i, end: eol, text: stripped });
          i = eol;
          continue;
        }
      }
    }

    if (!/\s/.test(ch)) hasCode = true;
    i++;
  }

  if (options?.streaming) {
    return { batches, leftover: editedSlice(batchStart, len) };
  }

  // Trailing batch after last GO (or when no GO existed in the file)
  pushBatch(batchStart, len, len, 1);

  return { batches, leftover: '' };
}

export function splitStatements(sql: string, dialect: DialectId = FALLBACK_DIALECT): string[] {
  const caps = getSqlSyntaxCapabilities(dialect);

  if (caps.batchSeparator === 'go') {
    const { batches } = scanGoBatches(sql, { stripLine: caps.stripCliMetaCommands });
    const statements: string[] = [];
    for (const b of batches) {
      for (let k = 0; k < b.count; k++) {
        statements.push(b.text);
      }
    }
    return statements;
  }

  // Delegate to the DELIMITER-aware scanner for scripts that use it
  if (caps.supportsDelimiterDirective && /^\s*DELIMITER\b/im.test(sql)) {
    return splitWithDelimiterDirectives(sql, blockCommentOptions(caps));
  }

  sql = commentOutCliCommands(sql, dialect);

  const tokens = tokenize(sql, dialect);
  const statements: string[] = [];
  let current = '';
  let hasCode = false;
  // Track nesting depth of compound blocks (BEGIN, IF, WHILE, LOOP, CASE)
  // so we don't split on semicolons inside them.
  let compoundDepth = 0;
  let isCompound: boolean | undefined;
  let lastNonWsToken = '';

  for (const token of tokens) {
    const isExecComment =
      caps.executableComments && token.type === 'comment' && isExecutableComment(token.value);
    const isCode = token.type !== 'whitespace' && (token.type !== 'comment' || isExecComment);
    if (isCode) {
      const word = token.value.toLowerCase();
      const step = compoundStep(word, lastNonWsToken, caps);
      if (step !== 0) {
        isCompound ??= isStatementCompound(current, dialect);
        if (isCompound) compoundDepth = Math.max(0, compoundDepth + step);
      }
      lastNonWsToken = word;
    }

    if (token.type === 'punctuation' && token.value === ';' && compoundDepth === 0) {
      const trimmed = current.trim();
      if (hasCode && trimmed) statements.push(trimmed);
      current = '';
      hasCode = false;
      lastNonWsToken = '';
      isCompound = undefined;
    } else {
      if (isCode) hasCode = true;
      current += token.value;
    }
  }

  const tail = current.trim();
  if (hasCode && tail) statements.push(tail);
  return statements;
}

export function splitStatementsWithRanges(
  sql: string,
  dialect: DialectId = FALLBACK_DIALECT
): StatementRange[] {
  const caps = getSqlSyntaxCapabilities(dialect);

  if (caps.batchSeparator === 'go') {
    // Directives are stripped inside the scan, so the ranges stay offsets into the editor text.
    const { batches } = scanGoBatches(sql, { stripLine: caps.stripCliMetaCommands });
    return batches.map(b => ({
      text: b.text,
      start: b.start,
      end: b.end,
      count: b.count
    }));
  }

  // For DELIMITER scripts, compute approximate ranges from the raw text
  if (caps.supportsDelimiterDirective && /^\s*DELIMITER\b/im.test(sql)) {
    const stmts = splitWithDelimiterDirectives(sql, blockCommentOptions(caps));
    const ranges: StatementRange[] = [];
    let searchFrom = 0;
    for (const stmt of stmts) {
      const probe = stmt.slice(0, 30).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const match = sql.slice(searchFrom).search(new RegExp(probe));
      const start = match >= 0 ? searchFrom + match : searchFrom;
      const end = start + stmt.length;
      ranges.push({ text: stmt, start, end });
      searchFrom = end;
    }
    return ranges;
  }

  sql = commentOutCliCommands(sql, dialect);

  const tokens = tokenize(sql, dialect);
  const statements: StatementRange[] = [];
  let currentText = '';
  let startOffset = -1;
  let compoundDepth = 0;
  let isCompound: boolean | undefined;
  let lastNonWsToken = '';

  for (const token of tokens) {
    const isExecComment =
      caps.executableComments && token.type === 'comment' && isExecutableComment(token.value);
    if (token.type !== 'whitespace' && (token.type !== 'comment' || isExecComment)) {
      const word = token.value.toLowerCase();
      const step = compoundStep(word, lastNonWsToken, caps);
      if (step !== 0) {
        isCompound ??= isStatementCompound(currentText, dialect);
        if (isCompound) compoundDepth = Math.max(0, compoundDepth + step);
      }
      lastNonWsToken = word;
    }

    if (token.type === 'whitespace' && currentText === '') continue;
    if (token.type === 'comment' && !isExecComment && currentText === '') continue;

    if (startOffset === -1) startOffset = token.start;

    if (token.type === 'punctuation' && token.value === ';' && compoundDepth === 0) {
      const trimmed = currentText.trim();
      if (trimmed) {
        statements.push({ text: trimmed, start: startOffset, end: token.end });
      }
      currentText = '';
      startOffset = -1;
      lastNonWsToken = '';
      isCompound = undefined;
    } else {
      currentText += token.value;
    }
  }

  const tail = currentText.trim();
  if (tail && startOffset !== -1) {
    statements.push({ text: tail, start: startOffset, end: sql.length });
  }

  return statements;
}

/**
 * Scans `sql` forward from `from` looking for the first occurrence of
 * `delimiter` that is NOT inside a string literal, backtick identifier,
 * or SQL comment.  Returns the index of the first character of the
 * delimiter, or -1 if not found.
 */
function findNextDelimiter(
  sql: string,
  from: number,
  delimiter: string,
  commentOpts: BlockCommentOptions
): number {
  const dLen = delimiter.length;
  const len = sql.length;
  let i = from;

  while (i <= len - dLen) {
    const ch = sql[i];

    // Single-quoted string literal (handles '' escapes and backslash escapes)
    if (ch === "'") {
      i++;
      while (i < len) {
        if (sql[i] === "'" && sql[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          i++;
          break;
        }
        if (sql[i] === '\\') i++; // skip backslash-escaped character
        i++;
      }
      continue;
    }

    // Backtick-quoted identifier
    if (ch === '`') {
      i++;
      while (i < len && sql[i] !== '`') i++;
      i++;
      continue;
    }

    // Double-quoted identifier / string
    if (ch === '"') {
      i++;
      while (i < len) {
        if (sql[i] === '"' && sql[i + 1] === '"') {
          i += 2;
          continue;
        }
        if (sql[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // Line comment --
    if (ch === '-' && sql[i + 1] === '-') {
      while (i < len && sql[i] !== '\n') i++;
      continue;
    }

    // # line comment
    if (ch === '#') {
      while (i < len && sql[i] !== '\n') i++;
      continue;
    }

    // Block comment /* */ (including executable comments)
    if (ch === '/' && sql[i + 1] === '*') {
      const end = skipBlockComment(sql, i, commentOpts);
      if (end === -1) return -1;
      i = end;
      continue;
    }

    // Delimiter match
    if (sql.slice(i, i + dLen) === delimiter) return i;

    i++;
  }
  return -1;
}

/**
 * Splits a SQL script that contains DELIMITER directives into individual
 * statements.  Unlike the tokenizer-based split, this works at the raw text
 * level and only splits on the *currently active* delimiter — so internal
 * semicolons inside a DELIMITER ;; block are never treated as separators.
 */
function splitWithDelimiterDirectives(sql: string, commentOpts: BlockCommentOptions): string[] {
  const statements: string[] = [];
  let delimiter = ';';
  let pos = 0;
  const len = sql.length;

  while (pos < len) {
    // Skip leading whitespace / blank lines
    while (pos < len && /\s/.test(sql[pos])) pos++;
    if (pos >= len) break;

    // Check for a DELIMITER directive at this position
    // (it must occupy a whole "line" — no leading SQL before it)
    const rest = sql.slice(pos);
    const dirMatch = rest.match(/^DELIMITER[ \t]+(\S+)[ \t]*(?:\r?\n|$)/i);
    if (dirMatch) {
      delimiter = dirMatch[1];
      pos += dirMatch[0].length;
      continue;
    }

    // Find the next occurrence of the current delimiter in the raw text
    const delimIdx = findNextDelimiter(sql, pos, delimiter, commentOpts);

    if (delimIdx === -1) {
      // No more delimiters — collect the rest as a final statement
      const stmt = sql.slice(pos).trim();
      if (stmt) statements.push(stmt);
      break;
    }

    const stmt = sql.slice(pos, delimIdx).trim();
    if (stmt) statements.push(stmt);

    pos = delimIdx + delimiter.length;
  }

  return statements;
}

/**
 * How `word` changes the depth of blocks in a compound statement. The first word that does decides whether the statement is
 * one, since its opening is complete by then: reading the statement so far again and again is quadratic.
 */
function compoundStep(word: string, previousWord: string, caps: SqlSyntaxCapabilities): number {
  if (word === 'end') return -1;
  if (word === 'begin') return 1;
  return previousWord !== 'end' && caps.compoundBlockKeywords?.includes(word) ? 1 : 0;
}

function isStatementCompound(stmtText: string, dialect: DialectId): boolean {
  const caps = getSqlSyntaxCapabilities(dialect);
  let clean = stmtText.trim();
  while (true) {
    if (clean.startsWith('--')) {
      const idx = clean.indexOf('\n');
      if (idx === -1) {
        clean = '';
        break;
      }
      clean = clean.slice(idx + 1).trim();
      continue;
    }
    if (caps.extraLineCommentPrefixes.some(prefix => clean.startsWith(prefix))) {
      const idx = clean.indexOf('\n');
      if (idx === -1) {
        clean = '';
        break;
      }
      clean = clean.slice(idx + 1).trim();
      continue;
    }
    if (clean.startsWith('/*')) {
      const idx = clean.indexOf('*/');
      if (idx === -1) {
        break;
      }
      clean = clean.slice(idx + 2).trim();
      continue;
    }
    break;
  }

  return caps.compoundStatementStarter?.test(clean) ?? false;
}

export function getActiveStatement(
  statements: StatementRange[],
  cursorOffset: number
): StatementRange | null {
  if (statements.length === 0) return null;

  const exact = statements.find(s => cursorOffset >= s.start && cursorOffset <= s.end);
  if (exact) return exact;

  const before = [...statements].reverse().find(s => s.end <= cursorOffset);
  if (before) return before;

  const after = statements.find(s => s.start >= cursorOffset);
  return after || statements[0];
}

// ── T-SQL: the statement under the caret ────────────────────────────────────────────────────────────

/** `BEGIN <word>` where the word means this is not a block: transactions, dialogs, conversation timers. */
const BEGIN_NOT_A_BLOCK = new Set(['tran', 'transaction', 'distributed', 'dialog', 'conversation']);

/** A body that runs to the end of the batch: no `END` closes it and `;` inside belongs to it. */
const BATCH_LONG_OBJECTS = new Set(['proc', 'procedure', 'function', 'trigger', 'view']);

/**
 * Splits ONE `GO` batch into statements, as ranges into the whole document (`base` is where `text` starts in it).
 *
 * T-SQL semicolons are optional, so a statement ends only at a `;` (or at a closing `END` of a `BEGIN` block) and
 * never at a guessed keyword: statements written without semicolons stay together as one unit. Every doubt is
 * resolved toward "keep it together", because running half of a statement (an `UPDATE` without its `WHERE`) is
 * worse than running two.
 *
 * - `CASE … END` is an expression; it never ends a statement.
 * - `BEGIN TRAN` / `BEGIN DIALOG` are not blocks; `END CONVERSATION` is not a block end.
 * - `IF … ; ELSE …` and `IF … BEGIN … END ELSE …` stay whole, as does `BEGIN TRY … END TRY BEGIN CATCH … END CATCH`.
 * - `CREATE|ALTER [OR ALTER] PROC|FUNCTION|TRIGGER|VIEW` runs to the end of the batch.
 */
export function splitTsqlBatch(text: string, base: number, dialect: DialectId): StatementRange[] {
  const caps = getSqlSyntaxCapabilities(dialect);
  const sig = tokenize(text, dialect).filter(t => t.type !== 'whitespace' && t.type !== 'comment');
  const word = (i: number): string => {
    const t = sig[i];
    return t && (t.type === 'keyword' || t.type === 'identifier') ? t.value.toLowerCase() : '';
  };
  const isSemicolon = (i: number) => sig[i]?.type === 'punctuation' && sig[i].value === ';';

  const units: StatementRange[] = [];
  const stack: Array<'begin' | 'try' | 'catch' | 'case'> = [];
  let first = -1;
  let toBatchEnd = false;

  const close = (last: number) => {
    const from = sig[first].start;
    const to = sig[last].end;
    units.push({
      text: caps.stripCliMetaCommands(text.slice(from, to)),
      start: base + from,
      end: base + to
    });
    first = -1;
    stack.length = 0;
  };

  for (let i = 0; i < sig.length; i++) {
    if (first < 0) {
      if (isSemicolon(i)) continue; // a stray `;` is not a statement
      first = i;
      let k = i + 1;
      if (word(i) === 'create' || word(i) === 'alter') {
        if (word(k) === 'or' && word(k + 1) === 'alter') k += 2;
        toBatchEnd = BATCH_LONG_OBJECTS.has(word(k));
      } else {
        toBatchEnd = false;
      }
    }
    if (toBatchEnd) continue;

    const w = word(i);
    if (w === 'begin') {
      const next = word(i + 1);
      if (BEGIN_NOT_A_BLOCK.has(next)) continue;
      if (next === 'try' || next === 'catch') {
        stack.push(next);
        i++;
      } else {
        stack.push('begin');
      }
    } else if (w === 'case') {
      stack.push('case');
    } else if (w === 'end') {
      const next = word(i + 1);
      if (next === 'conversation') continue;
      if (next === 'try' || next === 'catch') i++;
      const kind = stack.pop();
      if (stack.length === 0 && kind && kind !== 'case') {
        let last = i;
        if (isSemicolon(last + 1)) last++;
        const following = word(last + 1);
        const continues =
          following === 'else' ||
          (kind === 'try' && following === 'begin' && word(last + 2) === 'catch');
        if (!continues) close(last);
        i = last;
      }
    } else if (isSemicolon(i) && stack.length === 0) {
      if (word(i + 1) === 'else') continue;
      close(i);
    }
  }
  if (first >= 0) close(sig.length - 1);
  return units;
}

/**
 * The T-SQL statement under `cursorOffset`: the `GO` batch holding the caret is found first (a statement never spans
 * a `GO`), then the statement inside it. Ranges are offsets into `sql`, whichever batch they sit in.
 */
export function getActiveTsqlStatement(
  sql: string,
  cursorOffset: number,
  dialect: DialectId
): StatementRange | null {
  const caps = getSqlSyntaxCapabilities(dialect);
  const { batches } = scanGoBatches(sql, { stripLine: caps.stripCliMetaCommands });
  // A batch owns everything after the previous GO line, so a caret in the blank lines or comments above its first
  // statement picks this batch and not the one before it.
  const batchRanges: StatementRange[] = batches.map((b, i) => ({
    text: b.text,
    start: i === 0 ? 0 : batches[i - 1].end + 1,
    end: b.end
  }));
  const batchRange = getActiveStatement(batchRanges, cursorOffset);
  const batch = batchRange && batches[batchRanges.indexOf(batchRange)];
  if (!batch) return null;
  const units = splitTsqlBatch(sql.slice(batch.start, batch.bodyEnd), batch.start, dialect);
  const unit = getActiveStatement(units, cursorOffset);
  return unit && { ...unit, batchStart: batch.start };
}

/**
 * What a plain Run executes with nothing selected: the unit under the caret, found the way the dialect's
 * `cursorStatementScanner` says.
 */
export function getCursorStatement(
  sql: string,
  dialect: DialectId,
  cursorOffset: number
): StatementRange | null {
  if (getSqlSyntaxCapabilities(dialect).cursorStatementScanner === 'tsql') {
    return getActiveTsqlStatement(sql, cursorOffset, dialect);
  }
  return getActiveStatement(splitStatementsWithRanges(sql, dialect), cursorOffset);
}
