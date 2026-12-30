import { tokenize } from '@host/shared/sqlTokenizer';

/**
 * How many values one statement takes, so that the flat list of a script can be cut per statement: the renderer puts the
 * values of all statements one after the other.
 */
export function countPlaceholders(sql: string): number {
  return tokenize(sql, 'sqlite').filter(t => t.type === 'parameter').length;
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
