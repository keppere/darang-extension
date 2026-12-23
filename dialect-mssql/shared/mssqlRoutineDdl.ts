/**
 * Rewrites a leading `CREATE PROCEDURE`, `CREATE PROC`, or `CREATE FUNCTION` DDL statement
 * to `CREATE OR ALTER ...`. If the statement already starts with `CREATE OR ALTER`, it is
 * returned verbatim.
 */
export function rewriteToCreateOrAlter(ddl: string, _kind?: 'PROCEDURE' | 'FUNCTION'): string {
  let i = 0;
  const len = ddl.length;

  while (i < len) {
    const ch = ddl[i];
    const next = i + 1 < len ? ddl[i + 1] : '';

    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if (ch === '-' && next === '-') {
      const nl = ddl.indexOf('\n', i + 2);
      i = nl === -1 ? len : nl + 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < len && depth > 0) {
        if (ddl[i] === '/' && ddl[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (ddl[i] === '*' && ddl[i + 1] === '/') {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      continue;
    }

    const rest = ddl.slice(i);
    if (/^CREATE\s+OR\s+ALTER\s+(?:PROCEDURE|PROC|FUNCTION)\b/i.test(rest)) {
      return ddl;
    }

    const match = rest.match(/^(CREATE)(\s+)((?:PROCEDURE|PROC|FUNCTION)\b)/i);
    if (match) {
      const gap = match[2];
      // SQL Server stores a CREATE OR ALTER definition with "OR ALTER" cut out but BOTH spaces around it kept
      // (three spaces where one stood). Hand it a gap that is already that wide minus what the cut adds, and
      // every save of an unchanged header stores the same text instead of two more spaces each time.
      const spaced =
        !/[\r\n]/.test(gap) && gap.length >= 3
          ? ` OR ALTER${' '.repeat(gap.length - 2)}`
          : ` OR ALTER${gap}`;
      return ddl.slice(0, i) + match[1] + spaced + match[3] + rest.slice(match[0].length);
    }

    break;
  }

  return ddl;
}
