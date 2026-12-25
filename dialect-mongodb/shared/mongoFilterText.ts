// ──────────────────────────────────────────────
// mongoFilterText.ts: the text of a filter, sort, projection or collation as the one object it holds, and the text of one
// value in an editor. The script parser's own value reader reads both, so the text is never evaluated.
// ──────────────────────────────────────────────

import { parseExpressionAt, tokTypes, tokenizer, type Expression } from 'acorn';
import type { MongoScriptProblem } from './mongoScript';
import { ACORN_OPTIONS, readShellText, type ShellTextResult } from './mongoScript/parseMongoScript';
import { readObject, readValue } from './mongoScript/readValue';
import { refuse } from './mongoScript/scriptError';
import type { MongoObject, MongoValue } from './mongoValue';

export type MongoObjectTextResult =
  /** `object` is absent when the text is blank. */
  | { readonly ok: true; readonly object?: MongoObject }
  | { readonly ok: false; readonly problem: MongoScriptProblem };

export function readObjectText(
  text: string,
  example = '{ status: "open" }'
): MongoObjectTextResult {
  if (text.trim() === '') return { ok: true };
  const result = readOne(text, 'object', node =>
    node.type === 'ObjectExpression'
      ? readObject(node)
      : refuse(node, `Write one object, as in ${example}`)
  );
  return result.ok ? { ok: true, object: result.value } : { ok: false, problem: result.error };
}

/** One value of any type in shell syntax: `5`, `ISODate("…")`, `[1, 2]`. */
export function readValueText(text: string): ShellTextResult<MongoValue> {
  return readOne(text, 'value', readValue);
}

function readOne<T>(text: string, what: string, read: (node: Expression) => T): ShellTextResult<T> {
  return readShellText(text, () => {
    const node = parseExpressionAt(text, 0, ACORN_OPTIONS);
    const value = read(node);
    // Blanks in place of the value keep the positions of what follows it.
    const rest = tokenizer(' '.repeat(node.end) + text.slice(node.end), ACORN_OPTIONS).getToken();
    if (rest.type !== tokTypes.eof) return refuse(rest, `Nothing can follow the ${what}`);
    return value;
  });
}

export interface ProblemExcerpt {
  readonly before: string;
  /** Blank when something is missing at the end of the line. */
  readonly fault: string;
  readonly after: string;
}

const EXCERPT_CONTEXT = 40;

/** The line a problem is on, cut down to what stands around it. */
export function problemExcerpt(text: string, { start, end }: MongoScriptProblem): ProblemExcerpt {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  const nextBreak = text.indexOf('\n', start);
  const lineEnd = nextBreak === -1 ? text.length : nextBreak;
  const faultEnd = Math.min(Math.max(end, start + 1), lineEnd);
  const from = Math.max(lineStart, start - EXCERPT_CONTEXT);
  const to = Math.min(lineEnd, faultEnd + EXCERPT_CONTEXT);
  return {
    before: (from > lineStart ? '…' : '') + text.slice(from, start),
    fault: text.slice(start, faultEnd) || ' ',
    after: text.slice(faultEnd, to) + (to < lineEnd ? '…' : '')
  };
}
