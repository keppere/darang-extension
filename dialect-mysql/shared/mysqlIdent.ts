// Names and code of MySQL and MariaDB DDL, whatever the quotes: backticks, `"…"` (`ANSI_QUOTES`) or none.

/** Whether a backslash in a text is a plain character for a session with this `sql_mode`. */
export const hasPlainBackslash = (sqlMode = ''): boolean =>
  /(?:^|,)NO_BACKSLASH_ESCAPES(?:,|$)/i.test(sqlMode);

/** `value` between quotes, for a statement that is read under `sqlMode`. */
export const quoteMysqlText = (value: string, sqlMode?: string): string =>
  `'${(hasPlainBackslash(sqlMode) ? value : value.replace(/\\/g, '\\\\')).replace(/'/g, "''")}'`;

// One comment, or one quoted text or name. A backslash escapes in a text, never between backticks.
const NON_CODE =
  /--(?=\s|$)[^\n]*|#[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|`(?:[^`]|``)*`?|'(?:[^'\\]|''|\\[\s\S])*'?|"(?:[^"\\]|""|\\[\s\S])*"?/g;

const blank = (text: string) => text.replace(/[^\n]/g, ' ');

/** `sql` with spaces for its comments, so that every offset stays the same. */
export const maskMysqlComments = (sql: string): string =>
  sql.replace(NON_CODE, token => (/^['"`]/.test(token) ? token : blank(token)));

/** `sql` with spaces for its comments and for what stands between quotes. */
export const maskMysqlNonCode = (sql: string): string =>
  sql.replace(NON_CODE, token => {
    const quote = token[0];
    if (!/['"`]/.test(quote)) return blank(token);
    const isClosed = token.length > 1 && token.endsWith(quote);
    return quote + blank(token.slice(1, isClosed ? -1 : undefined)) + (isClosed ? quote : '');
  });

export interface MysqlIdentMatch {
  name: string;
  start: number;
  end: number;
}

export function skipWhitespace(src: string, i: number): number {
  while (i < src.length && /\s/.test(src[i])) i++;
  return i;
}

/**
 * Reads a MySQL/MariaDB identifier at `pos` (after skipping leading whitespace).
 * Supports `` `quoted` `` (`` `` `` escape), `"quoted"` (`""` escape), and bare Unicode word names.
 */
export function readMysqlIdent(src: string, pos: number): MysqlIdentMatch | null {
  let i = skipWhitespace(src, pos);
  if (i >= src.length) return null;
  const start = i;
  const ch = src[i];
  if (ch === '`' || ch === '"') {
    i++;
    let name = '';
    while (i < src.length) {
      if (src[i] === ch) {
        if (src[i + 1] === ch) {
          name += ch;
          i += 2;
        } else {
          i++;
          return { name, start, end: i };
        }
      } else {
        name += src[i];
        i++;
      }
    }
    return null;
  }
  const m = /^[\p{L}\p{N}_$]+/u.exec(src.slice(i));
  if (!m) return null;
  return { name: m[0], start, end: i + m[0].length };
}

/** Reads `name` or `schema.name`, returning the name span (for replacing the object name alone). */
export function readQualifiedMysqlIdent(
  src: string,
  pos: number
): { schema?: string; name: string; nameStart: number; nameEnd: number; end: number } | null {
  const first = readMysqlIdent(src, pos);
  if (!first) return null;
  const afterFirst = skipWhitespace(src, first.end);
  if (src[afterFirst] === '.') {
    const second = readMysqlIdent(src, afterFirst + 1);
    if (!second) return null;
    return {
      schema: first.name,
      name: second.name,
      nameStart: second.start,
      nameEnd: second.end,
      end: second.end
    };
  }
  return {
    name: first.name,
    nameStart: first.start,
    nameEnd: first.end,
    end: first.end
  };
}

export interface MysqlRoutineHeaderSpan {
  /** The database in front of the name, if the statement says one. */
  schema?: string;
  name: string;
  nameStart: number;
  nameEnd: number;
  /** Where `CREATE` stands. */
  createStart: number;
  /** The `IF NOT EXISTS` in front of the name, if there is one. */
  ifNotExists?: { start: number; end: number };
  /** Index right after `CREATE [OR REPLACE] ` — where a `DEFINER = …` clause belongs if missing. */
  definerInsertAt: number;
  hasDefiner: boolean;
}

/**
 * Locates the `CREATE [OR REPLACE] [DEFINER = …] [AGGREGATE] {FUNCTION|PROCEDURE} [IF NOT EXISTS] [<db>.]<name>(` header
 * in `ddl`, returning character offsets into the original (unmasked) string.
 */
export function findMysqlRoutineHeader(
  ddl: string,
  expectedKind?: 'FUNCTION' | 'PROCEDURE'
): MysqlRoutineHeaderSpan | null {
  const masked = maskMysqlNonCode(ddl);
  const code = maskMysqlComments(ddl);
  const createRe = /\bCREATE\b(?:\s+OR\s+REPLACE)?/gi;
  let createMatch: RegExpExecArray | null;
  while ((createMatch = createRe.exec(masked)) !== null) {
    let i = createMatch.index + createMatch[0].length;
    const definerInsertAt = i;
    i = skipWhitespace(masked, i);
    let hasDefiner = false;
    const definerKw = /^DEFINER\s*=\s*/i.exec(masked.slice(i));
    if (definerKw) {
      hasDefiner = true;
      i += definerKw[0].length;
      const currentUser = /^CURRENT_USER(?:\s*\(\s*\))?/i.exec(masked.slice(i));
      if (currentUser) {
        i += currentUser[0].length;
      } else {
        const userPart = readMysqlDefinerPart(code, i);
        if (!userPart) continue;
        i = skipWhitespace(masked, userPart.end);
        if (masked[i] === '@') {
          const hostPart = readMysqlDefinerPart(code, i + 1);
          if (!hostPart) continue;
          i = hostPart.end;
        }
      }
      i = skipWhitespace(masked, i);
    }

    const kindMatch = /^(?:AGGREGATE\s+)?(FUNCTION|PROCEDURE)\b(\s+IF\s+NOT\s+EXISTS\b)?/i.exec(
      masked.slice(i)
    );
    if (!kindMatch) continue;
    const kind = kindMatch[1].toUpperCase() as 'FUNCTION' | 'PROCEDURE';
    if (expectedKind && kind !== expectedKind) continue;
    i += kindMatch[0].length;
    const ifNotExists = kindMatch[2] ? { start: i - kindMatch[2].length, end: i } : undefined;

    const ident = readQualifiedMysqlIdent(code, i);
    if (!ident) continue;
    const openParen = skipWhitespace(masked, ident.end);
    if (masked[openParen] !== '(') continue;

    return {
      schema: ident.schema,
      name: ident.name,
      nameStart: ident.nameStart,
      nameEnd: ident.nameEnd,
      createStart: createMatch.index,
      ifNotExists,
      definerInsertAt,
      hasDefiner
    };
  }
  return null;
}

/** Reads one user or host token of a DEFINER clause (backtick, double-quote, single-quote, or bare). */
export function readMysqlDefinerPart(
  src: string,
  pos: number
): { start: number; end: number } | null {
  let i = skipWhitespace(src, pos);
  if (i >= src.length) return null;
  const start = i;
  const ch = src[i];
  if (ch === '`' || ch === '"' || ch === "'") {
    i++;
    while (i < src.length) {
      if (src[i] === ch) {
        if (src[i + 1] === ch) i += 2;
        else return { start, end: i + 1 };
      } else if (src[i] === '\\' && ch !== '`') {
        i += 2;
      } else {
        i++;
      }
    }
    return null;
  }
  const m = /^[^\s@();,`"'=]+/.exec(src.slice(i));
  if (!m) return null;
  return { start, end: i + m[0].length };
}
