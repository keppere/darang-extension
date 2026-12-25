import type { BodyFormat } from '@ext/http/shared/bodyFormat';

export type TokenKind = 'key' | 'string' | 'number' | 'word' | 'tag' | 'comment';

/** A found text within a row. */
export interface RowMark {
  start: number;
  end: number;
  isCurrent: boolean;
}

export interface RowSegment {
  text: string;
  token?: TokenKind;
  mark?: 'match' | 'current';
}

interface Token {
  start: number;
  end: number;
  kind: TokenKind;
}

/** A string that does not end goes on in the next row. */
const JSON_TOKENS =
  /(?<text>"(?:[^"\\]|\\.)*(?:"|\\?$))(?<colon>\s*:)?|(?<number>-?\d[\d.eE+-]*)|(?<word>\b(?:true|false|null)\b)/g;
const MARKUP = /<!--.*?(?:-->|$)|<[/!?]?[a-z_:][^>]*>?/gi;
const IN_TAG =
  /(?<name>^<[/!?]?[\w:.-]+|[/?]?>$)|(?<text>"[^"]*(?:"|$)|'[^']*(?:'|$))|(?<key>[\w:.-]+(?=\s*=))/g;

function jsonTokens(text: string): Token[] {
  return [...text.matchAll(JSON_TOKENS)].map(({ index, 0: found, groups = {} }) => {
    if (groups.text === undefined) {
      const kind = groups.number === undefined ? 'word' : 'number';
      return { start: index, end: index + found.length, kind };
    }
    const kind = groups.colon === undefined ? 'string' : 'key';
    return { start: index, end: index + groups.text.length, kind };
  });
}

function markupTokens(text: string): Token[] {
  return [...text.matchAll(MARKUP)].flatMap(({ index, 0: tag }): Token[] => {
    if (tag.startsWith('<!--')) {
      return [{ start: index, end: index + tag.length, kind: 'comment' }];
    }
    return [...tag.matchAll(IN_TAG)].map(({ index: within, 0: found, groups = {} }) => {
      const start = index + within;
      const kind =
        groups.name === undefined ? (groups.key === undefined ? 'string' : 'key') : 'tag';
      return { start, end: start + found.length, kind };
    });
  });
}

function tokensOf(text: string, format: BodyFormat | undefined): Token[] {
  if (format === undefined) return [];
  return format === 'json' ? jsonTokens(text) : markupTokens(text);
}

/** A row cut where its colour changes. What a row alone does not tell, such as the rest of a long string, stays plain. */
export function rowSegments(
  text: string,
  format: BodyFormat | undefined,
  marks: readonly RowMark[]
): RowSegment[] {
  const tokens = tokensOf(text, format);
  const cuts = new Set([0, text.length]);
  for (const { start, end } of [...tokens, ...marks]) {
    cuts.add(start);
    cuts.add(Math.min(end, text.length));
  }
  const places = [...cuts].sort((a, b) => a - b);
  return places.slice(0, -1).map((start, i) => {
    const covers = (span: { start: number; end: number }) =>
      span.start <= start && start < span.end;
    const mark = marks.find(covers);
    return {
      text: text.slice(start, places[i + 1]),
      token: tokens.find(covers)?.kind,
      mark: mark && (mark.isCurrent ? 'current' : 'match')
    };
  });
}
