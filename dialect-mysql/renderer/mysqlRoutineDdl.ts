// ──────────────────────────────────────────────
// mysqlRoutineDdl.ts — parse / assemble MySQL & MariaDB `CREATE FUNCTION` DDL for the structured
// MySQLFunctionEditor. Parsing runs against a comment/literal-masked copy of the text (reusing
// procedureDdl's maskNonCode) so a string or `-- …` comment mentioning a keyword can't derail it.
// The editor assembles the DDL from its fields on save — buildMySQLFunctionDdl is the source of
// truth, parseMySQLFunction only seeds the fields from an existing routine's SHOW CREATE output.
// ──────────────────────────────────────────────

import { maskNonCode } from '@host/renderer/objectEditors';

export type DataAccess = 'CONTAINS SQL' | 'NO SQL' | 'READS SQL DATA' | 'MODIFIES SQL DATA';
export type SqlSecurity = 'DEFINER' | 'INVOKER';

export interface RoutineParam {
  name: string;
  type: string;
}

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

/** Split a parameter list on top-level commas (commas inside `DECIMAL(10,2)` or `ENUM('a,b')`
 *  don't count). Returns trimmed clauses. */
function splitParams(list: string): string[] {
  const out: string[] = [];
  let cur = '';
  let depth = 0;
  let quote = '';
  for (let i = 0; i < list.length; i++) {
    const ch = list[i];
    if (quote) {
      cur += ch;
      if (ch === quote && list[i + 1] === quote) cur += list[++i];
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** `p_id INT` / `` `weird name` VARCHAR(20) `` → `{ name, type }`. Function params have no
 *  IN/OUT mode, but tolerate a leading one if the text carries it. */
export function parseParamClause(clause: string): RoutineParam {
  let rest = clause.trim().replace(/^(IN|OUT|INOUT)\s+/i, '');
  let name = '';
  if (rest.startsWith('`')) {
    // Step over the quoted name honouring `` escapes — a plain indexOf('`') would split a
    // name like `` `col``name` `` at the first backtick of the escaped pair.
    let i = 1;
    let n = '';
    for (; i < rest.length; i++) {
      if (rest[i] === '`') {
        if (rest[i + 1] === '`') {
          n += '`';
          i++;
        } else {
          i++;
          break;
        }
      } else {
        n += rest[i];
      }
    }
    name = n;
    rest = rest.slice(i);
  } else {
    const m = /^\S+/.exec(rest);
    name = m ? m[0] : '';
    rest = m ? rest.slice(m[0].length) : '';
  }
  return { name, type: rest.trim() };
}

export function parseParamList(list: string): RoutineParam[] {
  return splitParams(list).filter(Boolean).map(parseParamClause);
}

/** Locate `FUNCTION <db.>name ( … )` and return the name plus the raw parameter-list text. */
function findFunctionClause(
  ddl: string
): { name: string; params: string; paramsEnd: number } | null {
  const masked = maskNonCode(ddl);
  const kw = /\bFUNCTION\s+/gi;
  let match: RegExpExecArray | null;
  while ((match = kw.exec(masked)) !== null) {
    let i = match.index + match[0].length;
    const readIdent = (): string => {
      while (i < masked.length && /\s/.test(masked[i])) i++;
      if (ddl[i] === '`') {
        i++;
        let n = '';
        for (; i < ddl.length; i++) {
          if (ddl[i] === '`') {
            if (ddl[i + 1] === '`') {
              n += '`';
              i++;
            } else {
              i++;
              break;
            }
          } else n += ddl[i];
        }
        return n;
      }
      const m = /^[\w$]+/.exec(ddl.slice(i));
      if (!m) return '';
      i += m[0].length;
      return m[0];
    };

    let name = readIdent();
    while (i < masked.length && /\s/.test(masked[i])) i++;
    if (masked[i] === '.') {
      i++;
      name = readIdent();
    }
    while (i < masked.length && /\s/.test(masked[i])) i++;
    if (masked[i] !== '(') continue;

    const paramStart = i + 1;
    let depth = 1;
    i = paramStart;
    for (; i < masked.length && depth > 0; i++) {
      if (masked[i] === '(') depth++;
      else if (masked[i] === ')') depth--;
    }
    if (depth !== 0) return null;
    return { name, params: ddl.slice(paramStart, i - 1).trim(), paramsEnd: i };
  }
  return null;
}

/** Parse a `SHOW CREATE FUNCTION` (or hand-written) DDL into editor fields. Missing pieces fall
 *  back to sane defaults so the editor always opens in a coherent state. */
export function parseMySQLFunction(ddl: string): MySQLFunctionFields {
  const defaults = defaultFunctionFields();
  const clause = findFunctionClause(ddl);
  if (!clause) return { ...defaults, body: ddl.trim() || defaults.body };

  const masked = maskNonCode(ddl);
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
