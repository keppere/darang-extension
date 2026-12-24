// ──────────────────────────────────────────────
// formatMongoText.ts: formats what a user wrote. Unlike `formatMongoScript`, it keeps their comments.
// ──────────────────────────────────────────────

import { tokenizer, tokTypes, type Token } from 'acorn';
import { formatMongoCommand } from './formatMongoCommand';
import { ACORN_OPTIONS, parseMongoScript } from './parseMongoScript';
import { tokenValue } from './tokenValue';

/** The same text when it cannot be read, since nothing may be lost by formatting. */
export function formatMongoText(text: string): string {
  const parsed = parseMongoScript(text);
  if (!parsed.ok) return text;
  let result = '';
  let at = 0;
  for (const { command, start, end } of parsed.statements) {
    const own = text.slice(start, end);
    result += text.slice(at, start);
    result += canBeRewritten(own) ? `${formatMongoCommand(command)};` : own;
    at = end;
  }
  return result + text.slice(at);
}

/** A command holds no comments, and the time a `new Date()` stood for when it was read. */
function canBeRewritten(statement: string): boolean {
  let hasComment = false;
  const onComment = () => {
    hasComment = true;
  };
  const tokens = [...tokenizer(statement, { ...ACORN_OPTIONS, onComment })];
  return !hasComment && !tokens.some((_token, at) => isCurrentTime(tokens, at));
}

/** `new Date()`, `ISODate()`, and `new Date`, which needs no brackets. */
function isCurrentTime(tokens: readonly Token[], at: number): boolean {
  const name = tokens[at].type === tokTypes.name && tokenValue(tokens[at]);
  if (name !== 'Date' && name !== 'ISODate') return false;
  return tokens[at + 1]?.type === tokTypes.parenL
    ? tokens[at + 2]?.type === tokTypes.parenR
    : tokens[at - 1]?.type === tokTypes._new;
}
