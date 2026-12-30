import { tokenize } from '@host/shared/sqlTokenizer';

/** How the language of a query writes text: SQL, a language with JSON strings, or JavaScript objects (MongoDB). */
export type TextSyntax = 'sql' | 'esql' | 'dsl' | 'objects';

/** Where a variable stands in a query, which decides how its value is written there. */
export type VariablePlace =
  /** Between quotes the query has itself. `prefix` is what stands before the opening quote (`E'…'`). */
  | { kind: 'quoted'; quote: string; prefix: string }
  | { kind: 'comment' }
  /** What a column is compared with: `= $x`, `LIKE $x`, `IN ($x)`. */
  | { kind: 'value' }
  /** The path of a REST request. */
  | { kind: 'path' }
  /** Anywhere else: a column, a table, a number of rows. */
  | { kind: 'bare' };

const COMPARES =
  /(?:[=<>~]|\|\||~\*|\b(?:like|ilike|rlike|regexp|similar\s+to|between)|\bin\s*\((?:[^()]*,)?|\bbetween\s(?:(?!\band\b)[\s\S])+\band)\s*$/i;
const CLOSED_PARENTHESES = /\([^()]*\)/g;
/** The request line of the REST console up to its body, which may start on the same line. */
const REQUEST_PATH = /^\s*(?:GET|POST|PUT|PATCH|DELETE|HEAD)\s[^{[]*$/i;

interface Span {
  start: number;
  end: number;
  place: Extract<VariablePlace, { kind: 'quoted' | 'comment' }>;
}

/** The place of each offset in `query`; `offsets` is in ascending order. */
export function variablePlaces(
  query: string,
  offsets: readonly number[],
  syntax: TextSyntax,
  dialect?: string
): VariablePlace[] {
  const spans = syntax === 'sql' ? sqlSpans(query, dialect) : stringSpans(query, syntax);
  const code = withoutText(query, spans);
  let at = 0;
  return offsets.map(offset => {
    while (at < spans.length && spans[at].end <= offset) at++;
    const span = spans[at];
    return span && span.start < offset ? span.place : outside(code.slice(0, offset), syntax);
  });
}

/** The query with an `x` for each character of a string or name, and a blank for each of a comment. */
function withoutText(query: string, spans: readonly Span[]): string {
  let code = '';
  for (const { start, end, place } of spans) {
    code += query.slice(code.length, start);
    code += (place.kind === 'comment' ? ' ' : 'x').repeat(end - start);
  }
  return code + query.slice(code.length);
}

function outside(before: string, syntax: TextSyntax): VariablePlace {
  switch (syntax) {
    case 'dsl':
      return REQUEST_PATH.test(before.slice(before.lastIndexOf('\n') + 1))
        ? { kind: 'path' }
        : { kind: 'value' };
    case 'objects':
      return before.endsWith('.') ? { kind: 'bare' } : { kind: 'value' };
    default: {
      let open = before;
      for (let last = ''; last !== open;) {
        last = open;
        open = open.replace(CLOSED_PARENTHESES, ' ');
      }
      return COMPARES.test(open) ? { kind: 'value' } : { kind: 'bare' };
    }
  }
}

function sqlSpans(query: string, dialect?: string): Span[] {
  return tokenize(query, dialect).flatMap(({ type, value, start, end }): Span[] => {
    if (type === 'comment') return [{ start, end, place: { kind: 'comment' } }];
    const opening = /^([a-z]*)(['"`[$])/i.exec(value);
    if ((type !== 'literal' && type !== 'identifier') || !opening) return [];
    return [{ start, end, place: { kind: 'quoted', quote: opening[2], prefix: opening[1] } }];
  });
}

const RAW_STRING = /"""[\s\S]*?(?:"""|$)/;
const DOUBLE_QUOTED = /"(?:\\[\s\S]|[^"\\])*(?:"|$)/;
const SINGLE_QUOTED = /'(?:\\[\s\S]|[^'\\])*(?:'|$)/;
const TEMPLATE = /`(?:\\[\s\S]|[^`\\])*(?:`|$)/;
const COMMENT = /\/\/.*|\/\*[\s\S]*?(?:\*\/|$)/;
/** A `/` where a value starts, which is no division. */
const PATTERN = /(?<=[:(,=[]\s*)\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+(?:\/|$)/;

const oneOf = (flags: string, ...parts: RegExp[]) =>
  new RegExp(parts.map(part => part.source).join('|'), flags);

const TEXTS: Record<Exclude<TextSyntax, 'sql'>, RegExp> = {
  esql: oneOf('g', RAW_STRING, DOUBLE_QUOTED, /`[^`]*(?:`|$)/, COMMENT),
  dsl: oneOf('g', RAW_STRING, DOUBLE_QUOTED, /(?<![^\n])[ \t]*(?:#|\/\/).*/),
  objects: oneOf('g', DOUBLE_QUOTED, SINGLE_QUOTED, TEMPLATE, COMMENT, PATTERN)
};

function stringSpans(query: string, syntax: Exclude<TextSyntax, 'sql'>): Span[] {
  return Array.from(query.matchAll(TEXTS[syntax]), ({ 0: text, index: start }): Span => {
    const quote = /^(?:"""|["'`]|\/(?![/*]))/.exec(text)?.[0];
    return {
      start,
      end: start + text.length,
      place: quote ? { kind: 'quoted', quote, prefix: '' } : { kind: 'comment' }
    };
  });
}
