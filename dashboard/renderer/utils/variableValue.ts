import { getSqlSyntaxCapabilities } from '@host/renderer/dialects';
import type { TextSyntax, VariablePlace } from './variablePlace';

type QuotedPlace = Extract<VariablePlace, { kind: 'quoted' }>;

/** A dialect that is not installed reads with the ANSI rules. */
const readsBackslashes = (dialect: string | undefined): boolean =>
  !!dialect && getSqlSyntaxCapabilities(dialect).valueEscape.backslashEscapes;

const doubleBackslashes = (text: string): string => text.replace(/\\/g, '\\\\');

/**
 * Escapes text for a single-quoted SQL string: quotes are doubled, and backslashes where the dialect reads them (MySQL).
 * NUL characters are removed.
 */
function escapeSqlString(value: string, dialect?: string): string {
  const cleaned = value.replace(/\0/g, '');
  return (readsBackslashes(dialect) ? doubleBackslashes(cleaned) : cleaned).replace(/'/g, "''");
}

/** Escapes text for a string in double quotes that cannot contain a raw line break (ES|QL, JSON, JavaScript). */
function escapeJsonString(value: string): string {
  return doubleBackslashes(value.replace(/\0/g, ''))
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
}

/** Escapes text for the quotes a SQL statement has around the variable. */
function escapeInSql(value: string, { quote, prefix }: QuotedPlace, dialect?: string): string {
  switch (quote) {
    case "'": {
      const text = escapeSqlString(value, dialect);
      return prefix.toLowerCase() === 'e' ? doubleBackslashes(text) : text;
    }
    case '$':
      // Dollar quotes have no escape: without a dollar sign the value cannot end them.
      return value.replace(/[\0$]/g, '');
    default: {
      // `"…"` is a string in MySQL and a name elsewhere: the mark is doubled in both.
      const mark = quote === '[' ? ']' : quote;
      const text = value.replace(/\0/g, '').replaceAll(mark, mark + mark);
      return mark === '"' && readsBackslashes(dialect) ? doubleBackslashes(text) : text;
    }
  }
}

/** The same for ES|QL, Query DSL and MongoDB. */
function escapeInText(value: string, quote: string, syntax: TextSyntax): string {
  switch (quote) {
    case "'":
      return escapeJsonString(value).replace(/\\"/g, '"').replace(/'/g, "\\'");
    case '`':
      return syntax === 'objects'
        ? value.replace(/\0/g, '').replace(/[\\`]|\$(?=\{)/g, '\\$&')
        : value.replace(/[\0`]/g, '');
    case '/':
      // The value is a piece of the pattern: only what would end the pattern is escaped.
      return value.replace(/\\.|\\$|[/\r\n\0]/g, found => {
        if (found === '/') return '\\/';
        return found.length === 2 ? found : '';
      });
    case '"""':
      // Nothing is escaped between three quotes, so the value can neither have them nor end in one.
      return value.replace(/\0/g, '').replace(/"{3,}/g, '""').replace(/"+$/, '');
    default:
      return escapeJsonString(value);
  }
}

const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const CONSTANT = /^(?:true|false|null)$/i;
const NAME = String.raw`[\p{L}_][\p{L}\p{N}_$]*(?:\.[\p{L}_][\p{L}\p{N}_$]*)*`;
const COLUMN = String.raw`${NAME}(?:\s+(?:asc|desc))?(?:\s+nulls\s+(?:first|last))?`;
const TIME_SPAN = String.raw`\d+\s+(?:second|minute|hour|day|week|month|quarter|year)s?`;
/** What stays bare outside of quotes: columns with their order, `*`, a number, a time span. */
const SIMPLE_PIECE = new RegExp(
  String.raw`^(?:\*|-?\d+(?:\.\d+)?|${TIME_SPAN}|${COLUMN}(?:\s*,\s*${COLUMN})*)$`,
  'iu'
);
/** The name of a collection may have a hyphen. */
const COLLECTION = /^[\p{L}\p{N}_$.-]+$/u;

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
 * bare elsewhere if it is a simple piece (columns, an order, a number, a time span). Anything that could be more than that is
 * quoted, so a value typed into the dashboard never becomes a part of the statement. The formats, which keep to the same rule:
 * - sqlquote: `'val1', 'val2'`
 * - csv: `val1,val2`, and pipe: `val1|val2`
 * - regex: `(val1|val2)`, each escaped for the pattern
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

  const kind = (format ?? '').toLowerCase();
  if (kind === 'raw') return values.join(',');
  if (place.kind === 'comment') return '';

  if (place.kind === 'quoted') {
    const escape = (v: string) =>
      syntax === 'sql' ? escapeInSql(v, place, dialect) : escapeInText(v, place.quote, syntax);
    if (kind === 'regex' || kind === 'pipe') return escape(alternatives(values, kind));
    return values.map(escape).join(kind === 'sqlquote' ? ', ' : ',');
  }

  const quote = (v: string) =>
    syntax === 'sql' ? `'${escapeSqlString(v, dialect)}'` : `"${escapeJsonString(v)}"`;
  const bareOrQuoted = (v: string) =>
    (syntax === 'objects' ? COLLECTION : SIMPLE_PIECE).test(v) ? v : quote(v);

  switch (kind) {
    case 'csv':
      return values.map(bareOrQuoted).join(',');
    case 'sqlquote':
      return values.map(quote).join(', ');
    case 'regex':
    case 'pipe':
      return bareOrQuoted(alternatives(values, kind));
  }

  switch (place.kind) {
    case 'path':
      return values.map(v => (/^[\w.*:,-]+$/.test(v) ? v : encodeURIComponent(v))).join(',');
    case 'value':
      return values
        .map(v => (!isList && (NUMBER.test(v) || CONSTANT.test(v)) ? v : quote(v)))
        .join(', ');
    case 'bare':
      return values.length > 1 ? values.map(quote).join(', ') : values.map(bareOrQuoted).join('');
    default:
      return place satisfies never;
  }
}

function alternatives(values: readonly string[], kind: 'regex' | 'pipe'): string {
  if (kind === 'pipe') return values.join('|');
  return `(${values.map(v => v.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')).join('|')})`;
}
