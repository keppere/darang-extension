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
  /(?:[=<>~]|~\*|\b(?:like|ilike|rlike|regexp|similar\s+to)|\bin\s*\((?:[^()]*,)?)\s*$/i;
const REQUEST_LINE = /^\s*(?:GET|POST|PUT|PATCH|DELETE|HEAD)\s/i;

/** The place of each offset in `query`; `offsets` is in ascending order. */
export function variablePlaces(
  query: string,
  offsets: readonly number[],
  syntax: TextSyntax,
  dialect?: string
): VariablePlace[] {
  const spans = syntax === 'sql' ? sqlSpans(query, dialect) : stringSpans(query, syntax);
  let at = 0;
  return offsets.map(offset => {
    while (at < spans.length && spans[at].end <= offset) at++;
    const span = spans[at];
    return span && span.start < offset ? span.place : outside(query, offset, syntax);
  });
}

function outside(query: string, offset: number, syntax: TextSyntax): VariablePlace {
  const before = query.slice(0, offset);
  switch (syntax) {
    case 'dsl':
      return REQUEST_LINE.test(before.slice(before.lastIndexOf('\n') + 1))
        ? { kind: 'path' }
        : { kind: 'value' };
    case 'objects':
      return before.endsWith('.') ? { kind: 'bare' } : { kind: 'value' };
    default:
      return COMPARES.test(before) ? { kind: 'value' } : { kind: 'bare' };
  }
}

interface Span {
  start: number;
  end: number;
  place: VariablePlace;
}

function sqlSpans(query: string, dialect?: string): Span[] {
  return tokenize(query, dialect).flatMap(({ type, value, start, end }): Span[] => {
    if (type === 'comment') return [{ start, end, place: { kind: 'comment' } }];
    const opening = /^([a-z]*)(['"`[$])/i.exec(value);
    if ((type !== 'literal' && type !== 'identifier') || !opening) return [];
    return [{ start, end, place: { kind: 'quoted', quote: opening[2], prefix: opening[1] } }];
  });
}

/** Strings that a backslash escapes in, and line comments. */
function stringSpans(query: string, syntax: TextSyntax): Span[] {
  const pattern =
    syntax === 'objects'
      ? /"(?:\\[\s\S]|[^"\\])*(?:"|$)|'(?:\\[\s\S]|[^'\\])*(?:'|$)|\/\/.*|\/\*[\s\S]*?(?:\*\/|$)/g
      : syntax === 'dsl'
        ? /"""[\s\S]*?(?:"""|$)|"(?:\\[\s\S]|[^"\\])*(?:"|$)|^\s*(?:#|\/\/).*/gm
        : /"""[\s\S]*?(?:"""|$)|"(?:\\[\s\S]|[^"\\])*(?:"|$)|`[^`]*(?:`|$)|\/\/.*|\/\*[\s\S]*?(?:\*\/|$)/g;
  return Array.from(query.matchAll(pattern), ({ 0: text, index: start }) => ({
    start,
    end: start + text.length,
    place: /^["'`]/.test(text)
      ? { kind: 'quoted', quote: text[0], prefix: '' }
      : { kind: 'comment' }
  }));
}
