// ──────────────────────────────────────────────
// formatMongoText.ts: formats what a user wrote. Unlike `formatMongoScript`, it keeps their comments.
// ──────────────────────────────────────────────

import { tokenizer, tokTypes } from 'acorn';
import { formatMongoCommand } from './formatMongoCommand';
import { parseMongoScript } from './parseMongoScript';

/** The same text when it cannot be read, since nothing may be lost by formatting. */
export function formatMongoText(text: string): string {
  const parsed = parseMongoScript(text);
  if (!parsed.ok) return text;
  let result = '';
  let at = 0;
  for (const { command, start, end } of parsed.statements) {
    const own = text.slice(start, end);
    result += text.slice(at, start);
    // A command holds no comments, so a statement with one inside stays as it is written.
    result += hasComment(own) ? own : `${formatMongoCommand(command)};`;
    at = end;
  }
  return result + text.slice(at);
}

function hasComment(statement: string): boolean {
  let found = false;
  const tokens = tokenizer(statement, {
    ecmaVersion: 'latest',
    onComment: () => {
      found = true;
    }
  });
  while (tokens.getToken().type !== tokTypes.eof);
  return found;
}
