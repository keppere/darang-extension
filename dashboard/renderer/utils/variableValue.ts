import { getSqlSyntaxCapabilities } from '@host/renderer/dialects';
import type { TextSyntax, VariablePlace } from './variablePlace';

/**
 * Escapes text for a single-quoted SQL string: quotes are doubled, and backslashes where the dialect reads them (MySQL).
 * NUL characters are removed.
 */
function escapeSqlString(value: string, dialect?: string): string {
  const cleaned = value.replace(/\0/g, '');
  // A dialect that is not installed reads with the ANSI rules.
  const readsBackslashes =
    !!dialect && getSqlSyntaxCapabilities(dialect).valueEscape.backslashEscapes;
  return (readsBackslashes ? cleaned.replace(/\\/g, '\\\\') : cleaned).replace(/'/g, "''");
}

/** Escapes text for a string in double quotes that cannot contain a raw line break (ES|QL, JSON, JavaScript). */
function escapeJsonString(value: string): string {
  return value
    .replace(/\0/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
}

/** Escapes text for the quotes a query already has around the variable. */
function escapeInside(
  value: string,
  place: Extract<VariablePlace, { kind: 'quoted' }>,
  syntax: TextSyntax,
  dialect?: string
): string {
  if (syntax !== 'sql') {
    if (place.quote === "'") {
      return escapeJsonString(value).replace(/\\"/g, '"').replace(/'/g, "\\'");
    }
    return place.quote === '`' ? value.replace(/[\0`]/g, '') : escapeJsonString(value);
  }
  switch (place.quote) {
    case "'": {
      const text = escapeSqlString(value, dialect);
      const isEscapeString = place.prefix.toLowerCase() === 'e';
      return isEscapeString ? text.replace(/\\/g, '\\\\') : text;
    }
    case '$':
      // Dollar quotes have no escape: without a dollar sign the value cannot end them.
      return value.replace(/[\0$]/g, '');
    default: {
      // `"…"` is a string in MySQL and a name elsewhere: the mark is doubled in both.
      const mark = place.quote === '[' ? ']' : place.quote;
      const text = value.replace(/\0/g, '').replaceAll(mark, mark + mark);
      const readsBackslashes =
        mark === '"' && !!dialect && getSqlSyntaxCapabilities(dialect).valueEscape.backslashEscapes;
      return readsBackslashes ? text.replace(/\\/g, '\\\\') : text;
    }
  }
}

const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const CONSTANT = /^(?:true|false|null)$/i;
const NAME = /^[\p{L}_][\p{L}\p{N}_$]*(?:\.[\p{L}_][\p{L}\p{N}_$]*)*$/u;

export interface VariableValueInput {
  value: string | string[];
  /** The part after the colon of `${name:format}`. */
  format?: string;
  includeAll?: boolean;
  allValue?: string;
  place: VariablePlace;
  syntax: TextSyntax;
  dialect?: string;
}

/**
 * The text a variable becomes in a query.
 *
 * Without a format its place decides: escaped between quotes of the query, quoted where a column is compared with it, and
 * bare elsewhere if it is a name or a number. Anything that could be more than that is quoted, so a value typed into the
 * dashboard never becomes a part of the statement. The formats:
 * - sqlquote: `'val1', 'val2'`
 * - csv: `val1,val2`, and pipe: `val1|val2` (escaped)
 * - regex: `(val1|val2)` (escaped for the pattern, then for the string)
 * - raw: `val1,val2`, as typed. The only way to put a piece of a statement in a variable.
 */
export function formatVariableValue(input: VariableValueInput): string {
  const { value, format, includeAll, allValue = '*', place, syntax, dialect } = input;
  const isList = Array.isArray(value);
  let values = (isList ? value : [value]).map(v => String(v ?? ''));

  if (includeAll && values.includes('$__all')) {
    if (allValue && allValue !== '*') return allValue;
    values = values.filter(v => v !== '$__all');
    if (values.length === 0) return '*';
  }

  const escape = (v: string) =>
    syntax === 'sql' ? escapeSqlString(v, dialect) : escapeJsonString(v);
  const quote = (v: string) => (syntax === 'sql' ? `'${escape(v)}'` : `"${escape(v)}"`);

  switch ((format ?? '').toLowerCase()) {
    case 'csv':
      return values.map(escape).join(',');
    case 'sqlquote':
      return values.map(quote).join(', ');
    case 'regex':
      return `(${values.map(v => escape(v.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&'))).join('|')})`;
    case 'pipe':
      return values.map(escape).join('|');
    case 'raw':
      return values.join(',');
  }

  switch (place.kind) {
    case 'comment':
      return '';
    case 'quoted':
      return values.map(v => escapeInside(v, place, syntax, dialect)).join(',');
    case 'path':
      return values.map(v => (/^[\w.*:-]+$/.test(v) ? v : encodeURIComponent(v))).join(',');
    case 'value':
      return values
        .map(v => (!isList && (NUMBER.test(v) || CONSTANT.test(v)) ? v : quote(v)))
        .join(', ');
    case 'bare':
      if (values.length > 1) return values.map(quote).join(', ');
      return values.map(v => (NUMBER.test(v) || NAME.test(v) ? v : quote(v))).join('');
    default:
      return place satisfies never;
  }
}
