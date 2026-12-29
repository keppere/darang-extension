// What stands between the parameters and the body of a routine, read as `SHOW CREATE` prints it: a backslash in the comment is an
// escape there, whatever the `sql_mode` of the routine.
import {
  hasPlainBackslash,
  maskMysqlComments,
  maskMysqlNonCode,
  quoteMysqlText,
  skipWhitespace
} from './mysqlIdent';

export type DataAccess = 'CONTAINS SQL' | 'NO SQL' | 'READS SQL DATA' | 'MODIFIES SQL DATA';
export type SqlSecurity = 'DEFINER' | 'INVOKER';

const DATA_ACCESS_VALUES: DataAccess[] = [
  'CONTAINS SQL',
  'NO SQL',
  'READS SQL DATA',
  'MODIFIES SQL DATA'
];

// The type token allows MySQL's multi-word type synonyms (`DOUBLE PRECISION`,
// `CHARACTER VARYING`, `NATIONAL VARCHAR`, `LONG VARBINARY`, …) — `[A-Za-z]+` alone would
// capture only the first word and silently truncate the saved return type.
const RETURNS =
  /^\s*RETURNS\s+((?:NATIONAL\s+CHARACTER\s+VARYING|NATIONAL\s+CHAR\s+VARYING|NATIONAL\s+CHARACTER|NATIONAL\s+VARCHAR|NATIONAL\s+CHAR|CHARACTER\s+VARYING|CHAR\s+VARYING|NCHAR\s+VARYING|DOUBLE\s+PRECISION|LONG\s+VARBINARY|LONG\s+VARCHAR|[A-Za-z]+)(?:\s*\([^)]*\))?(?:\s+UNSIGNED)?(?:\s+ZEROFILL)?(?:\s+(?:CHARACTER SET|CHARSET)\s+\w+)?(?:\s+COLLATE\s+\w+)?)/i;

const CHARACTERISTIC =
  /\s*(?:(NOT\s+)?(DETERMINISTIC)\b|LANGUAGE\s+SQL\b|(CONTAINS\s+SQL|NO\s+SQL|READS\s+SQL\s+DATA|MODIFIES\s+SQL\s+DATA)\b|SQL\s+SECURITY\s+(DEFINER|INVOKER)\b|COMMENT\s+'((?:[^'\\]|''|\\[\s\S])*)')/iy;

export interface RoutineCharacteristics {
  deterministic: boolean;
  dataAccess: DataAccess;
  sqlSecurity: SqlSecurity;
  comment: string;
  /** Where the comment stands, its quotes included. */
  commentSpan?: { start: number; end: number };
  bodyStart: number;
}

/** Where the parameter list that opens at or after `pos` ends, or -1. `masked` is the statement without its texts. */
export function endOfParams(masked: string, pos: number): number {
  let i = skipWhitespace(masked, pos);
  if (masked[i] !== '(') return -1;
  let depth = 0;
  for (; i < masked.length; i++) {
    if (masked[i] === '(') depth++;
    else if (masked[i] === ')' && --depth === 0) return i + 1;
  }
  return -1;
}

/** The type after `RETURNS`, and where it ends. */
export function readReturns(ddl: string, paramsEnd: number): { type: string; end: number } | null {
  // It stands right behind the parameters, or nowhere. Found in the masked copy, read from the raw one, which still has the values of an ENUM or SET.
  const match = RETURNS.exec(maskMysqlNonCode(ddl).slice(paramsEnd));
  if (!match) return null;
  const end = paramsEnd + match.index + match[0].length;
  return {
    type: ddl
      .slice(end - match[1].length, end)
      .replace(/\s+/g, ' ')
      .trim(),
    end
  };
}

/** Reads the characteristics from `start` on; the first text that is none is where the body starts. The ones that are not
 *  there have the server's default: `SHOW CREATE` leaves those out. */
export function readCharacteristics(ddl: string, start: number): RoutineCharacteristics {
  const code = maskMysqlComments(ddl);
  const found: RoutineCharacteristics = {
    deterministic: false,
    dataAccess: 'CONTAINS SQL',
    sqlSecurity: 'DEFINER',
    comment: '',
    bodyStart: start
  };
  CHARACTERISTIC.lastIndex = start;
  for (let match = CHARACTERISTIC.exec(code); match; match = CHARACTERISTIC.exec(code)) {
    const [, not, deterministic, access, security, comment] = match;
    const accessName = access?.replace(/\s+/g, ' ').toUpperCase();
    if (deterministic) found.deterministic = !not;
    found.dataAccess = DATA_ACCESS_VALUES.find(v => v === accessName) ?? found.dataAccess;
    if (security) found.sqlSecurity = /INVOKER/i.test(security) ? 'INVOKER' : 'DEFINER';
    found.bodyStart = CHARACTERISTIC.lastIndex;
    if (comment !== undefined) {
      found.comment = unescapeText(comment);
      found.commentSpan = { start: found.bodyStart - comment.length - 2, end: found.bodyStart };
    }
  }
  return found;
}

const ESCAPED: Record<string, string> = { n: '\n', r: '\r', t: '\t', '0': '\0', Z: '\x1a' };

const unescapeText = (text: string): string =>
  text.replace(/''|\\([\s\S])/g, (_, char?: string) =>
    char === undefined ? "'" : (ESCAPED[char] ?? char)
  );

/** `ddl` with its comment written for `sqlMode`, so that saving what `SHOW CREATE` printed doubles no backslash. */
export function commentForMode(ddl: string, nameEnd: number, sqlMode?: string): string {
  if (!hasPlainBackslash(sqlMode)) return ddl;
  const paramsEnd = endOfParams(maskMysqlNonCode(ddl), nameEnd);
  if (paramsEnd === -1) return ddl;
  const { comment, commentSpan } = readCharacteristics(
    ddl,
    readReturns(ddl, paramsEnd)?.end ?? paramsEnd
  );
  if (!commentSpan) return ddl;
  return (
    ddl.slice(0, commentSpan.start) + quoteMysqlText(comment, sqlMode) + ddl.slice(commentSpan.end)
  );
}
