import { tokenize } from '@host/shared/sqlTokenizer';

/**
 * Which value (from 0) each placeholder of a statement takes, as SQLite numbers them: `?` the one after the highest so far,
 * `?3` the third, and a name used twice the same one.
 */
export function placeholderSlots(placeholders: readonly string[]): number[] {
  const named = new Map<string, number>();
  let count = 0;
  return placeholders.map(text => {
    const numbered = /^\?(\d+)$/.exec(text);
    const slot = numbered ? Number(numbered[1]) - 1 : (named.get(text) ?? count);
    if (text !== '?' && !numbered) named.set(text, slot);
    count = Math.max(count, slot + 1);
    return slot;
  });
}

/** How many values one statement takes, so that the flat list of a script can be cut per statement. */
export function countPlaceholders(sql: string): number {
  const placeholders = tokenize(sql, 'sqlite').filter(t => t.type === 'parameter');
  return Math.max(0, ...placeholderSlots(placeholders.map(t => t.value)).map(slot => slot + 1));
}

/**
 * Whether a part of a split script is a statement, not only a comment or a stray `;`. `SELECT 1; -- note` splits into two,
 * and an engine refuses a text without a statement.
 */
export function isExecutableSql(sql: string): boolean {
  return tokenize(sql, 'sqlite').some(
    t => t.type !== 'comment' && t.type !== 'whitespace' && t.type !== 'punctuation'
  );
}
