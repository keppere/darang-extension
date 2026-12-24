// ──────────────────────────────────────────────
// statementRanges.ts: where the statements of a text stand, for "run the one at the cursor". It also answers for text
// with a mistake in it, so that a statement being written does not stop the finished ones from running.
// ──────────────────────────────────────────────

import { tokenizer, tokTypes } from 'acorn';
import { ACORN_OPTIONS, MAX_SCRIPT_BYTES, parseMongoScript } from './parseMongoScript';
import { tokenValue } from './tokenValue';

export interface TextRange {
  /** Offsets in the text (UTF-16), the closing semicolon included. */
  readonly start: number;
  readonly end: number;
}

export function statementRanges(text: string): readonly TextRange[] {
  if (text.length > MAX_SCRIPT_BYTES) return [];
  const parsed = parseMongoScript(text);
  return parsed.ok ? parsed.statements : scanStatements(text);
}

/** The statement the cursor is in or next to: on its line, else the one before it, else the first. */
export function statementAt(
  text: string,
  offset: number,
  ranges: readonly TextRange[] = statementRanges(text)
): TextRange | undefined {
  const lineEnd = text.indexOf('\n', offset);
  const isOnLine = ({ start }: TextRange) => start >= offset && (lineEnd === -1 || start < lineEnd);
  return (
    ranges.find(({ start, end }) => start <= offset && offset <= end) ??
    ranges.find(isOnLine) ??
    ranges.filter(({ end }) => end <= offset).at(-1) ??
    ranges[0]
  );
}

/** A statement ends at `;` outside brackets, or where a line starts with `db`. */
function scanStatements(text: string): TextRange[] {
  const ranges: TextRange[] = [];
  let from = 0;
  while (from < text.length) {
    const { found, stoppedAt } = scanFrom(text, from);
    ranges.push(...found);
    if (stoppedAt === undefined) break;
    // The rest of the line cannot be read (a string without its end), so go on with the next statement.
    const next = /^[ \t]*db\b/m.exec(text.slice(nextLine(text, stoppedAt)));
    const resume = next ? nextLine(text, stoppedAt) + next.index : text.length;
    const last = ranges.at(-1);
    const isOpen = last !== undefined && text[last.end - 1] !== ';';
    const start = isOpen ? last.start : stoppedAt;
    if (isOpen) ranges.pop();
    ranges.push({ start, end: start + text.slice(start, resume).trimEnd().length });
    from = resume;
  }
  return ranges;
}

function nextLine(text: string, offset: number): number {
  const end = text.indexOf('\n', offset);
  return end === -1 ? text.length : end + 1;
}

function scanFrom(text: string, from: number): { found: TextRange[]; stoppedAt?: number } {
  const found: TextRange[] = [];
  let start: number | undefined;
  let end = from;
  let depth = 0;
  const finish = () => {
    if (start !== undefined) found.push({ start, end });
    start = undefined;
    depth = 0;
  };
  try {
    const tokens = tokenizer(text.slice(from), ACORN_OPTIONS);
    for (let token = tokens.getToken(); token.type !== tokTypes.eof; token = tokens.getToken()) {
      const at = from + token.start;
      const isLineStart = /(?:^|\n)[ \t]*$/.test(text.slice(Math.max(end - 1, 0), at));
      if (token.type === tokTypes.name && tokenValue(token) === 'db' && isLineStart) finish();
      if (token.type === tokTypes.semi && depth === 0) {
        end = from + token.end;
        finish();
        continue;
      }
      const { label } = token.type;
      if (['(', '[', '{', '${'].includes(label)) depth++;
      else if ([')', ']', '}'].includes(label)) depth = Math.max(0, depth - 1);
      start ??= at;
      end = from + token.end;
    }
    finish();
    return { found };
  } catch (err) {
    finish();
    const pos = err instanceof SyntaxError && 'pos' in err ? Number(err.pos) : 0;
    return { found, stoppedAt: from + pos };
  }
}
