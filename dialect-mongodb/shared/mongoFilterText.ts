// ──────────────────────────────────────────────
// mongoFilterText.ts: the text of a filter, sort, projection or collation as the one object it holds. The script parser's
// own value reader reads it, so the text is never evaluated.
// ──────────────────────────────────────────────

import { parseExpressionAt, tokTypes, tokenizer } from 'acorn';
import type { MongoScriptProblem } from './mongoScript';
import { ACORN_OPTIONS, readShellText } from './mongoScript/parseMongoScript';
import { readObject } from './mongoScript/readValue';
import { refuse } from './mongoScript/scriptError';
import type { MongoObject } from './mongoValue';

export type MongoObjectTextResult =
  /** `object` is absent when the text is blank. */
  | { readonly ok: true; readonly object?: MongoObject }
  | { readonly ok: false; readonly problem: MongoScriptProblem };

export function readObjectText(text: string): MongoObjectTextResult {
  if (text.trim() === '') return { ok: true };
  const result = readShellText(text, () => {
    const node = parseExpressionAt(text, 0, ACORN_OPTIONS);
    if (node.type !== 'ObjectExpression') {
      return refuse(node, 'Write one object, as in { status: "open" }');
    }
    // Blanks in place of the object keep the positions of what follows it.
    const rest = tokenizer(' '.repeat(node.end) + text.slice(node.end), ACORN_OPTIONS).getToken();
    if (rest.type !== tokTypes.eof) return refuse(rest, 'Nothing can follow the object');
    return readObject(node);
  });
  return result.ok ? { ok: true, object: result.value } : { ok: false, problem: result.error };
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
