/**
 * Turns a column's DEFAULT, as the catalog reports it, into the plain value a new grid row can show.
 *
 * Only a literal qualifies (`'active'`, `0`, `1.5`, `true`). A function or expression (`now()`,
 * `CURRENT_TIMESTAMP`, `nextval(...)`, `uuid()`) has no value until the database evaluates it, so the grid
 * leaves that cell unset and the database fills it in. Returns `undefined` for those, and for `NULL`.
 */

/** A column that has a DEFAULT; `defaultValue` is set only when it is a plain literal. */
export interface ColumnDefault {
  defaultValue?: string;
}

// A cast can carry a precision and scale (`'0.00'::numeric(10, 2)`), so the type part allows a comma.
const QUOTED = /^N?'((?:[^']|'')*)'(?:::[\w\s."[\](),]+)?$/i;
const NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?(?:::[\w\s."[\](),]+)?$/i;
const NULL_DEFAULT = /^\(*\s*null\s*\)*(?:::[\w\s."[\](),]+)?$/i;
const BOOLEAN = /^(true|false)$/i;

/** Remove parentheses that wrap the whole text (`((0))`, `('x')`), never a pair that only starts it (`(a)+(b)`). */
function stripWrappingParens(text: string): string {
  let out = text.trim();
  while (out.startsWith('(') && out.endsWith(')')) {
    let depth = 0;
    let wrapsAll = true;
    let inString = false;
    for (let i = 0; i < out.length; i++) {
      const ch = out[i];
      if (ch === "'") inString = !inString;
      if (inString) continue;
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0 && i < out.length - 1) {
          wrapsAll = false;
          break;
        }
      }
    }
    if (!wrapsAll) break;
    out = out.slice(1, -1).trim();
  }
  return out;
}

/** `DEFAULT NULL` (e.g. `NULL::text`, SQL Server `(NULL)`): the same as having no default. */
export function isNullColumnDefault(raw: string | null | undefined): boolean {
  return raw !== null && raw !== undefined && NULL_DEFAULT.test(raw.trim());
}

/** SQL-default engines (file engines, SQL Server and most servers): the default is SQL text (`'x'::text`, `((0))`, `42`). */
export function literalColumnDefault(raw: string | null | undefined): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  const text = stripWrappingParens(raw);
  if (text === '') return undefined;

  const quoted = QUOTED.exec(text);
  if (quoted) return quoted[1].replace(/''/g, "'");
  if (NUMBER.test(text)) return text.replace(/::.*$/, '').trim();
  if (BOOLEAN.test(text)) return text.toLowerCase();
  return undefined;
}

// Anything that looks like a function call is left to the database, as is a bit literal (`b'1'`): MariaDB
// flags no expression default, so `curtime()`, `rand()` or `unix_timestamp()` arrive as plain text. Not filling
// in a string default that happens to look like a call is the safe mistake.
const MYSQL_EXPRESSION =
  /^(?:\(|\w+\s*\(|current_(?:timestamp|date|time|user|role)\b|localtime|localtimestamp|b'[01]*'$)/i;

/**
 * Backtick dialects: `COLUMN_DEFAULT` is the bare value (`active`, `0`) and an expression default carries `DEFAULT_GENERATED`
 * in `EXTRA`. MariaDB quotes its strings (`'active'`) and writes functions as `current_timestamp()`.
 */
export function mysqlLiteralColumnDefault(
  raw: string | null | undefined,
  extra?: string | null
): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (/\bDEFAULT_GENERATED\b/i.test(extra ?? '')) return undefined;
  const trimmed = raw.trim();
  if (/^null$/i.test(trimmed)) return undefined;
  const quoted = /^'((?:[^'\\]|\\.|'')*)'$/.exec(trimmed);
  if (quoted) return quoted[1].replace(/\\(.)/g, '$1').replace(/''/g, "'");
  if (MYSQL_EXPRESSION.test(trimmed)) return undefined;
  return raw;
}
