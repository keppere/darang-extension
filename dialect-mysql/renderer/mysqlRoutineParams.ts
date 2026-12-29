/** The parameter list of a routine. Apart from the DDL parser, which loads the object editors: the menus read this one. */

export interface RoutineParam {
  name: string;
  type: string;
}

/** Split a parameter list on top-level commas (commas inside `DECIMAL(10,2)` or `ENUM('a,b')`
 *  don't count). Returns trimmed clauses. */
export function splitParams(list: string): string[] {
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

/**
 * The script "Call…" opens for a procedure: a `:name` placeholder for each argument that takes a value. An OUT or INOUT
 * argument needs a user variable, which the script reads afterwards.
 */
export function buildMysqlCall(qualifiedName: string, argTypes: string): string {
  const inputs: string[] = [];
  const variables: string[] = [];
  const taken = new Set<string>();
  const args = splitParams(argTypes).map((clause, index) => {
    const { name } = parseParamClause(clause);
    let argument = /^[a-z_]\w*$/i.test(name) ? name : '';
    // User variables ignore case.
    for (let n = index + 1; !argument || taken.has(argument.toLowerCase()); n++)
      argument = `arg${n}`;
    taken.add(argument.toLowerCase());
    const mode = /^(OUT|INOUT)\s/i.exec(clause)?.[1].toUpperCase();
    if (!mode) return `:${argument}`;
    variables.push(`@${argument}`);
    if (mode === 'INOUT') inputs.push(`SET @${argument} = :${argument};`);
    return `@${argument}`;
  });
  return [
    ...inputs,
    `CALL ${qualifiedName}(${args.join(', ')});`,
    ...(variables.length > 0 ? [`SELECT ${variables.join(', ')};`] : [])
  ].join('\n');
}
