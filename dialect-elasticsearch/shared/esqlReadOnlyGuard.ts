import type { DialectId } from '@shared/types/connection.types';
import { tokenize } from '@host/shared/sqlTokenizer';

/** Same shape as the SQL guards' verdict. */
export interface EsqlVerdict {
  allowed: boolean;
  reason?: string;
}

const ESQL_LEADERS = new Set(['from', 'row', 'show']);

const SQL_WRITE_KEYWORDS = new Set([
  'delete',
  'insert',
  'update',
  'drop',
  'alter',
  'create',
  'truncate',
  'grant',
  'revoke',
  'merge',
  'replace'
]);

/**
 * Whether an ES|QL query may run in a read-only context (a chart widget, an AI query).
 *
 * ES|QL has no write command: a query is a source command (`FROM`, `ROW`, `SHOW`) followed by a `|`
 * pipeline of processing commands. So the guard asks for one query that starts with a source command.
 * An attempt to run a SQL write, or two statements chained with `;`, is refused with a reason.
 */
export function assessEsqlReadOnly(query: string, dialect: DialectId): EsqlVerdict {
  const tokens = tokenize(query, dialect, { mode: 'esql' }).filter(
    t => t.type !== 'whitespace' && t.type !== 'comment'
  );
  if (tokens.length === 0) return { allowed: true };

  const leader = tokens[0].value.toLowerCase();
  if (!ESQL_LEADERS.has(leader)) {
    if (SQL_WRITE_KEYWORDS.has(leader)) {
      return {
        allowed: false,
        reason: `Widgets can only run read-only queries. This one contains ${tokens[0].value.toUpperCase()}.`
      };
    }
    return {
      allowed: false,
      reason: 'ES|QL queries here must start with FROM, ROW or SHOW.'
    };
  }

  const firstSemicolon = tokens.findIndex(t => t.value === ';');
  if (firstSemicolon !== -1 && tokens.slice(firstSemicolon + 1).some(t => t.value !== ';')) {
    return {
      allowed: false,
      reason:
        'Only a single query can run here. Statements chained with a semicolon are not allowed.'
    };
  }

  return { allowed: true };
}
