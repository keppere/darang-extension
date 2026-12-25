import { safeDecodePercent } from '../transfer/textHelpers';
import { parseTemplate } from '../variables';

/**
 * A segment of a path, or a value of a query, as the fixed texts around its variables: `user-{{id}}.json` is
 * `['user-', '.json']`. One text is a fixed one, and two empty texts are a variable that fills all of it.
 */
export type TextPattern = readonly string[];

/** Variables side by side are one: nothing says where the first ends. */
function patternOf(pieces: readonly (string | undefined)[]): TextPattern {
  const texts = [''];
  let isAfterVariable = false;
  for (const piece of pieces) {
    if (piece === undefined) {
      if (!isAfterVariable) texts.push('');
      isAfterVariable = true;
    } else if (piece !== '') {
      texts[texts.length - 1] += piece;
      isAfterVariable = false;
    }
  }
  return texts;
}

/** Of a text that is not encoded. */
export const compileText = (template: string): TextPattern =>
  patternOf(parseTemplate(template).map(part => (part.kind === 'text' ? part.text : undefined)));

/** Of a path that starts with `/`, whose first segment is the one after it. */
export function compilePath(template: string): TextPattern[] {
  const segments: (string | undefined)[][] = [[]];
  for (const part of parseTemplate(template)) {
    if (part.kind === 'variable') {
      segments[segments.length - 1].push(undefined);
      continue;
    }
    const [first, ...others] = part.text.split('/');
    segments[segments.length - 1].push(first);
    segments.push(...others.map(text => [text]));
  }
  return segments.slice(1).map(pieces => patternOf(pieces).map(safeDecodePercent));
}

/**
 * Whether a text fits, with at least one character for each variable. The fixed texts are looked for one after another,
 * each at its first place: no regular expression, whose time a collection from elsewhere could make endless.
 */
export function matchesText(pattern: TextPattern, text: string): boolean {
  if (pattern.length === 1) return text === pattern[0];
  const first = pattern[0];
  const last = pattern[pattern.length - 1];
  const end = text.length - last.length;
  if (!text.startsWith(first) || !text.endsWith(last)) return false;
  let position = first.length;
  for (const fixed of pattern.slice(1, -1)) {
    const found = text.indexOf(fixed, position + 1);
    if (found === -1) return false;
    position = found + fixed.length;
  }
  return position + 1 <= end;
}

/** Of a pattern without a variable more than of any other, and else the more the longer its fixed texts are. */
const fixedness = (pattern: TextPattern): number =>
  pattern.length === 1 ? Infinity : pattern.reduce((length, text) => length + text.length, 0);

/** Below zero when `a` says more, which the first segment that differs decides. Both have as many segments. */
export function comparePaths(a: readonly TextPattern[], b: readonly TextPattern[]): number {
  for (const [index, pattern] of a.entries()) {
    const own = fixedness(pattern);
    const other = fixedness(b[index]);
    if (own !== other) return own > other ? -1 : 1;
  }
  return 0;
}
