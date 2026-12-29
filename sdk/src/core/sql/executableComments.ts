import type { DialectId } from '@shared/types/connection.types';
import { getSqlSyntaxCapabilities } from '@core/dialects/sql-syntax/registry';
import { tokenize } from './tokenizer';

/** The first line of a MariaDB dump: a client reads it, no server runs it. */
const SANDBOX_MARK = /^\/\*M?!999999\\-/;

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
