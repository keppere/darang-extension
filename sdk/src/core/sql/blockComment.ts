import type { SqlSyntaxCapabilities } from '@shared/extension-api/dialects/sqlSyntax';

/** The first line of a MariaDB dump: a client reads it, no server runs it. */
export const SANDBOX_MARK = /^\/\*M?!999999\\-/;

export interface BlockCommentOptions {
  // Whether ordinary block comments nest (they do on SQL Server).
  nest: boolean;
  // Whether slash-star-bang and slash-star-M-bang hold SQL with inner comments, strings and quoted names.
  executableComments: boolean;
  // Whether `\` escapes the next character inside `'...'` and `"..."` within an executable comment.
  backslashEscapes: boolean;
  // Whether `#` starts a line comment inside an executable comment.
  hashIsComment: boolean;
}

export function blockCommentOptions(
  caps: Pick<
    SqlSyntaxCapabilities,
    'blockCommentsNest' | 'executableComments' | 'valueEscape' | 'extraLineCommentPrefixes'
  > | null
): BlockCommentOptions {
  return {
    nest: caps?.blockCommentsNest ?? false,
    executableComments: caps?.executableComments ?? false,
    backslashEscapes: caps?.valueEscape.backslashEscapes ?? false,
    hashIsComment: caps?.extraLineCommentPrefixes.includes('#') ?? false
  };
}

// True when a comment token is an executable comment (slash-star-bang or slash-star-M-bang), excluding the MariaDB sandbox mark.
export function isExecutableComment(comment: string): boolean {
  if (!/^\/\*M?!/.test(comment) || SANDBOX_MARK.test(comment)) return false;
  const inner = /^\/\*M?!(?:\d{5,6})?([\s\S]*?)\*\/$/.exec(comment)?.[1];
  return inner !== undefined && inner.trim().length > 0;
}

function skipPlainBlockComment(sql: string, start: number, nest: boolean): number {
  const len = sql.length;
  let i = start + 2;
  let depth = 1;
  while (i < len) {
    if (sql[i] === '*' && sql[i + 1] === '/') {
      i += 2;
      if (--depth === 0) return i;
      continue;
    }
    if (nest && sql[i] === '/' && sql[i + 1] === '*') {
      depth++;
      i += 2;
      continue;
    }
    i++;
  }
  return -1;
}

function skipQuoted(sql: string, start: number, quote: string, honourBackslash: boolean): number {
  const len = sql.length;
  let i = start + 1;
  while (i < len) {
    if (sql[i] === quote && sql[i + 1] === quote) {
      i += 2;
      continue;
    }
    if (sql[i] === quote) return i + 1;
    if (honourBackslash && sql[i] === '\\') i++;
    i++;
  }
  return -1;
}

function executableCommentHeaderLen(sql: string, start: number): number {
  if (SANDBOX_MARK.test(sql.slice(start, start + 14))) return 0;
  if (sql[start + 2] === '!') return 3;
  if (sql[start + 2] === 'M' && sql[start + 3] === '!') return 4;
  return 0;
}

function skipExecutableComment(sql: string, bodyStart: number, opts: BlockCommentOptions): number {
  const len = sql.length;
  let i = bodyStart;
  while (i < len) {
    const ch = sql[i];
    if (ch === '*' && sql[i + 1] === '/') return i + 2;
    if (ch === '/' && sql[i + 1] === '*') {
      const end = skipPlainBlockComment(sql, i, false);
      if (end === -1) return -1;
      i = end;
      continue;
    }
    if (ch === "'") {
      const end = skipQuoted(sql, i, "'", opts.backslashEscapes);
      if (end === -1) return -1;
      i = end;
      continue;
    }
    if (ch === '"') {
      const end = skipQuoted(sql, i, '"', opts.backslashEscapes);
      if (end === -1) return -1;
      i = end;
      continue;
    }
    if (ch === '`') {
      const end = skipQuoted(sql, i, '`', false);
      if (end === -1) return -1;
      i = end;
      continue;
    }
    // The servers with executable comments want whitespace or a control character after `--` for a line comment.
    if (
      ch === '-' &&
      sql[i + 1] === '-' &&
      i + 2 < len &&
      (sql.charCodeAt(i + 2) <= 0x20 || /\s/.test(sql[i + 2]))
    ) {
      const nl = sql.indexOf('\n', i + 2);
      if (nl === -1) return -1;
      i = nl + 1;
      continue;
    }
    if (opts.hashIsComment && ch === '#') {
      const nl = sql.indexOf('\n', i + 1);
      if (nl === -1) return -1;
      i = nl + 1;
      continue;
    }
    i++;
  }
  return -1;
}

// Advances past a block comment starting at `sql[start]`. Returns the index just after its closing marker, or -1 if unterminated.
export function skipBlockComment(sql: string, start: number, opts: BlockCommentOptions): number {
  if (opts.executableComments) {
    const headerLen = executableCommentHeaderLen(sql, start);
    if (headerLen > 0) return skipExecutableComment(sql, start + headerLen, opts);
  }
  return skipPlainBlockComment(sql, start, opts.nest);
}
