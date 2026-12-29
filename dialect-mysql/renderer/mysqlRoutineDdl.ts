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
  quoteMysqlText,
  readQualifiedMysqlIdent,
  skipWhitespace
} from '../shared/mysqlIdent';
import {
  endOfParams,
  readCharacteristics,
  readReturns,
  type DataAccess,
  type SqlSecurity
} from '../shared/mysqlRoutineText';

export interface MySQLFunctionFields {
  name: string;
  /** MariaDB: called once per row of a group (`CREATE AGGREGATE FUNCTION`). */
  isAggregate: boolean;
  params: RoutineParam[];
  returns: string;
  deterministic: boolean;
  dataAccess: DataAccess;
  sqlSecurity: SqlSecurity;
  comment: string;
  /** The routine body verbatim — a `BEGIN … END` block or a single `RETURN <expr>`. */
  body: string;
}

export function defaultFunctionFields(): MySQLFunctionFields {
  return {
    name: 'new_function',
    isAggregate: false,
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
): { name: string; isAggregate: boolean; params: string; paramsEnd: number } | null {
  const masked = maskMysqlNonCode(ddl);
  const code = maskMysqlComments(ddl);
  const kw = /\b(AGGREGATE\s+)?FUNCTION\s+(?:IF\s+NOT\s+EXISTS\s+)?/gi;
  let match: RegExpExecArray | null;
  while ((match = kw.exec(masked)) !== null) {
    const ident = readQualifiedMysqlIdent(code, match.index + match[0].length);
    if (!ident) continue;
    const openParen = skipWhitespace(masked, ident.end);
    if (masked[openParen] !== '(') continue;
    const paramsEnd = endOfParams(masked, openParen);
    if (paramsEnd === -1) return null;
    return {
      name: ident.name,
      isAggregate: match[1] !== undefined,
      params: ddl.slice(openParen + 1, paramsEnd - 1).trim(),
      paramsEnd
    };
  }
  return null;
}

/** Parse a `SHOW CREATE FUNCTION` (or hand-written) DDL into editor fields. Missing pieces fall
 *  back to sane defaults so the editor always opens in a coherent state. */
export function parseMySQLFunction(ddl: string): MySQLFunctionFields {
  const defaults = defaultFunctionFields();
  const clause = findFunctionClause(ddl);
  if (!clause) return { ...defaults, body: ddl.trim() || defaults.body };

  const returns = readReturns(ddl, clause.paramsEnd);
  const { deterministic, dataAccess, sqlSecurity, comment, bodyStart } = readCharacteristics(
    ddl,
    returns?.end ?? clause.paramsEnd
  );

  return {
    name: clause.name || defaults.name,
    params: clause.params ? parseParamList(clause.params) : [],
    isAggregate: clause.isAggregate,
    returns: returns?.type ?? defaults.returns,
    deterministic,
    dataAccess,
    sqlSecurity,
    comment,
    body: ddl.slice(bodyStart).trim() || defaults.body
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
    `CREATE ${fields.isAggregate ? 'AGGREGATE ' : ''}FUNCTION ${q(database)}.${q(fields.name.trim() || 'new_function')}(${buildParamList(
      fields.params
    )})`,
    `RETURNS ${fields.returns.trim() || 'INT'}`,
    fields.deterministic ? 'DETERMINISTIC' : 'NOT DETERMINISTIC',
    fields.dataAccess,
    `SQL SECURITY ${fields.sqlSecurity}`
  ];
  if (fields.comment.trim()) {
    lines.push(`COMMENT ${quoteMysqlText(fields.comment)}`);
  }
  lines.push(fields.body.trim() || 'BEGIN\n  RETURN NULL;\nEND');
  return lines.join('\n');
}

export const normalizeRoutineDdl = (s: string) => s.replace(/\r\n/g, '\n').trim();
