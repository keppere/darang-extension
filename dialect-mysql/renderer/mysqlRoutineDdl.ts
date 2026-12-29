// ──────────────────────────────────────────────
// mysqlRoutineDdl.ts — parse / assemble MySQL & MariaDB `CREATE FUNCTION` DDL for the structured
// MySQLFunctionEditor. Parsing runs against a comment/literal-masked copy of the text (reusing
// procedureDdl's maskNonCode) so a string or `-- …` comment mentioning a keyword can't derail it.
// The editor assembles the DDL from its fields on save — buildMySQLFunctionDdl is the source of
// truth, parseMySQLFunction only seeds the fields from an existing routine's SHOW CREATE output.
// ──────────────────────────────────────────────

import { parseParamClause, splitParams, type RoutineParam } from './mysqlRoutineParams';
import {
  maskMysqlComments,
  maskMysqlNonCode,
  readQualifiedMysqlIdent,
  skipWhitespace
} from '../shared/mysqlIdent';

export type DataAccess = 'CONTAINS SQL' | 'NO SQL' | 'READS SQL DATA' | 'MODIFIES SQL DATA';
export type SqlSecurity = 'DEFINER' | 'INVOKER';

export interface MySQLFunctionFields {
  name: string;
  params: RoutineParam[];
  returns: string;
  deterministic: boolean;
  dataAccess: DataAccess;
  sqlSecurity: SqlSecurity;
  comment: string;
  /** The routine body verbatim — a `BEGIN … END` block or a single `RETURN <expr>`. */
  body: string;
}

const DATA_ACCESS_VALUES: DataAccess[] = [
  'CONTAINS SQL',
  'NO SQL',
  'READS SQL DATA',
  'MODIFIES SQL DATA'
];

export function defaultFunctionFields(): MySQLFunctionFields {
  return {
    name: 'new_function',
    params: [{ name: 'p', type: 'INT' }],
    returns: 'INT',
    deterministic: true,
    dataAccess: 'CONTAINS SQL',
    sqlSecurity: 'DEFINER',
    comment: '',
    body: 'BEGIN\n  RETURN p;\nEND'
  };
}

export function parseParamList(list: string): RoutineParam[] {
  return splitParams(list).filter(Boolean).map(parseParamClause);
}

/** Locate `FUNCTION <db.>name ( … )` and return the name plus the raw parameter-list text. */
function findFunctionClause(
  ddl: string
): { name: string; params: string; paramsEnd: number } | null {
  const masked = maskMysqlNonCode(ddl);
  const code = maskMysqlComments(ddl);
  const kw = /\bFUNCTION\s+/gi;
  let match: RegExpExecArray | null;
  while ((match = kw.exec(masked)) !== null) {
    const ident = readQualifiedMysqlIdent(code, match.index + match[0].length);
    if (!ident) continue;
    const openParen = skipWhitespace(masked, ident.end);
    if (masked[openParen] !== '(') continue;

    const paramStart = openParen + 1;
    let depth = 1;
    let i = paramStart;
    for (; i < masked.length && depth > 0; i++) {
      if (masked[i] === '(') depth++;
      else if (masked[i] === ')') depth--;
    }
    if (depth !== 0) return null;
    return { name: ident.name, params: ddl.slice(paramStart, i - 1).trim(), paramsEnd: i };
  }
  return null;
}

/** Parse a `SHOW CREATE FUNCTION` (or hand-written) DDL into editor fields. Missing pieces fall
 *  back to sane defaults so the editor always opens in a coherent state. */
export function parseMySQLFunction(ddl: string): MySQLFunctionFields {
  const defaults = defaultFunctionFields();
  const clause = findFunctionClause(ddl);
  if (!clause) return { ...defaults, body: ddl.trim() || defaults.body };

  const masked = maskMysqlNonCode(ddl);
  const afterParams = masked.slice(clause.paramsEnd);
  const afterParamsRaw = ddl.slice(clause.paramsEnd);

  // The type token allows MySQL's multi-word type synonyms (`DOUBLE PRECISION`,
  // `CHARACTER VARYING`, `NATIONAL VARCHAR`, `LONG VARBINARY`, …) — `[A-Za-z]+` alone would
  // capture only the first word and silently truncate the saved return type.
  const returnsMatch = afterParams.match(
    /\bRETURNS\s+((?:NATIONAL\s+CHARACTER\s+VARYING|NATIONAL\s+CHAR\s+VARYING|NATIONAL\s+CHARACTER|NATIONAL\s+VARCHAR|NATIONAL\s+CHAR|CHARACTER\s+VARYING|CHAR\s+VARYING|NCHAR\s+VARYING|DOUBLE\s+PRECISION|LONG\s+VARBINARY|LONG\s+VARCHAR|[A-Za-z]+)(?:\s*\([^)]*\))?(?:\s+UNSIGNED)?(?:\s+ZEROFILL)?(?:\s+(?:CHARACTER SET|CHARSET)\s+\w+)?(?:\s+COLLATE\s+\w+)?)/i
  );
  // Match against the masked copy for structural safety, but read the type text from the raw
  // copy — otherwise a `RETURNS ENUM('a','b')` / `SET(...)` comes back with its quoted values
  // blanked out. Capture group 1 is the trailing slice of the full match.
  let returns = defaults.returns;
  if (returnsMatch) {
    const g1Start = (returnsMatch.index ?? 0) + returnsMatch[0].length - returnsMatch[1].length;
    returns = afterParamsRaw
      .slice(g1Start, g1Start + returnsMatch[1].length)
      .replace(/\s+/g, ' ')
      .trim();
  }

  // Body starts at the first BEGIN / RETURN after the RETURNS clause.
  const searchFrom = returnsMatch ? (returnsMatch.index ?? 0) + returnsMatch[0].length : 0;
  const bodyRel = afterParams.slice(searchFrom).search(/\b(BEGIN|RETURN)\b/i);
  const bodyAbs = bodyRel === -1 ? -1 : clause.paramsEnd + searchFrom + bodyRel;
  const body = bodyAbs === -1 ? defaults.body : ddl.slice(bodyAbs).trim();

  // Characteristics live between the RETURNS clause and the body.
  const charsRegion = afterParams.slice(
    searchFrom,
    bodyRel === -1 ? undefined : searchFrom + bodyRel
  );
  const deterministic = /\bNOT\s+DETERMINISTIC\b/i.test(charsRegion)
    ? false
    : /\bDETERMINISTIC\b/i.test(charsRegion)
      ? true
      : defaults.deterministic;
  const dataAccess =
    DATA_ACCESS_VALUES.find(v =>
      new RegExp(`\\b${v.replace(/ /g, '\\s+')}\\b`, 'i').test(charsRegion)
    ) ?? defaults.dataAccess;
  const securityMatch = charsRegion.match(/\bSQL\s+SECURITY\s+(DEFINER|INVOKER)\b/i);
  const sqlSecurity = (securityMatch?.[1]?.toUpperCase() as SqlSecurity) ?? defaults.sqlSecurity;
  const commentMatch = afterParamsRaw
    .slice(searchFrom, bodyRel === -1 ? undefined : searchFrom + bodyRel)
    .match(/\bCOMMENT\s+'((?:[^']|'')*)'/i);
  const comment = commentMatch ? commentMatch[1].replace(/''/g, "'") : '';

  return {
    name: clause.name || defaults.name,
    params: clause.params ? parseParamList(clause.params) : [],
    returns,
    deterministic,
    dataAccess,
    sqlSecurity,
    comment,
    body
  };
}

const q = (n: string) => '`' + n.replace(/`/g, '``') + '`';

export function buildParamList(params: RoutineParam[]): string {
  return params
    .filter(p => p.name.trim() && p.type.trim())
    .map(p => `${q(p.name.trim())} ${p.type.trim()}`)
    .join(', ');
}

/** Assemble the full `CREATE FUNCTION` DDL from editor fields. `database` qualifies the name so
 *  the routine lands in the right schema regardless of the connection's current database. */
export function buildMySQLFunctionDdl(fields: MySQLFunctionFields, database: string): string {
  const lines = [
    `CREATE FUNCTION ${q(database)}.${q(fields.name.trim() || 'new_function')}(${buildParamList(
      fields.params
    )})`,
    `RETURNS ${fields.returns.trim() || 'INT'}`,
    fields.deterministic ? 'DETERMINISTIC' : 'NOT DETERMINISTIC',
    fields.dataAccess,
    `SQL SECURITY ${fields.sqlSecurity}`
  ];
  if (fields.comment.trim()) {
    lines.push(`COMMENT '${fields.comment.replace(/'/g, "''")}'`);
  }
  lines.push(fields.body.trim() || 'BEGIN\n  RETURN NULL;\nEND');
  return lines.join('\n');
}

export const normalizeRoutineDdl = (s: string) => s.replace(/\r\n/g, '\n').trim();
