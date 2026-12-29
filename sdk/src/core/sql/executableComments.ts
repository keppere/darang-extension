import type { DialectId } from '@shared/types/connection.types';
import { getSqlSyntaxCapabilities } from '@core/dialects/sql-syntax/registry';
import { SANDBOX_MARK } from './blockComment';
import { tokenize } from './tokenizer';

/**
 * `sql` with the text of its executable comments in the open. Some servers run what stands in a "slash-star-bang" comment
 * (and MariaDB in its "slash-star-M-bang" one): that is how a dump keeps a statement for the servers that know it. So a DROP
 * inside one is a DROP; every other comment stays a comment. The same characters inside a string literal stay text, and the
 * other dialects have no such comment.
 */
export function unwrapExecutableComments(sql: string, dialect: DialectId): string {
  if (!getSqlSyntaxCapabilities(dialect).executableComments || !/\/\*M?!/.test(sql)) return sql;
  return tokenize(sql, dialect)
    .map(({ type, value }) => {
      if (type !== 'comment' || SANDBOX_MARK.test(value)) return value;
      const text = /^\/\*M?!(?:\d{5,6})?([\s\S]*?)\*\/$/.exec(value)?.[1];
      return text === undefined ? value : ` ${text} `;
    })
    .join('');
}

/**
 * Whether some server leaves this comment out. A plain one for a version before 5.7 runs on all of them. MariaDB leaves
 * out those for 5.7 to 9.x, the others those marked for MariaDB, and each the ones for a version later than its own.
 */
function mayBeLeftOut(comment: string): boolean {
  if (SANDBOX_MARK.test(comment)) return false;
  const [, forMariaDB, version] = /^\/\*(M?)!(\d{5,6})?/.exec(comment) ?? [];
  return forMariaDB === 'M' || Number(version ?? 0) >= 50700;
}

/**
 * What a server runs that leaves out an executable comment. It closes it at the first end mark, also inside quotes, and goes
 * on from there. `undefined` when `sql` has no comment that a server may leave out.
 */
export function sqlBehindSkippedComments(sql: string, dialect: DialectId): string | undefined {
  if (!getSqlSyntaxCapabilities(dialect).executableComments || !/\/\*M?!/.test(sql))
    return undefined;
  if (
    !tokenize(sql, dialect).some(({ type, value }) => type === 'comment' && mayBeLeftOut(value))
  ) {
    return undefined;
  }
  return tokenize(sql, dialect, { skipExecutableComments: true })
    .map(({ type, value }) => (type === 'comment' ? ' ' : value))
    .join('');
}
