import { splitStatements, tokenize } from '@host/shared/sql';

/** `SET LOCAL`, `SET TRANSACTION` and `SET CONSTRAINTS` end with their transaction. */
const LEAVES_STATE_BY_KEYWORD =
  /^(?:set(?!\s+(?:local|transaction|constraints)\b)|prepare(?!\s+transaction\b)|listen|load|declare\b[\s\S]*\bwith\s+hold|create\s+(?:or\s+replace\s+)?(?:(?:global|local)\s+)?temp(?:orary)?|(?:select|with)\b[\s\S]*\binto\s+(?:(?:global|local)\s+)?temp(?:orary)?)\b/i;
const LEAVES_STATE_ANYWHERE =
  /\b(?:(?:set_config|pg_(?:try_)?advisory_lock(?:_shared)?)\s*\(|pg_temp\s*\.)/i;

/**
 * Whether `sql` leaves something on the session it ran on that later statements depend on: a setting, a temporary table,
 * a prepared statement, a lock. What a function does inside is not seen.
 */
export function leavesSessionState(sql: string): boolean {
  return splitStatements(sql, 'postgresql').some(statement => {
    const text = tokenize(statement, 'postgresql')
      .map(({ type, value }) => (type === 'comment' ? ' ' : type === 'literal' ? "''" : value))
      .join('')
      .trim();
    return LEAVES_STATE_BY_KEYWORD.test(text) || LEAVES_STATE_ANYWHERE.test(text);
  });
}
