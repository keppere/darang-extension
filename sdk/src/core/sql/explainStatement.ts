import type { DialectId } from '@shared/types/connection.types';
import { getSqlSyntaxCapabilities } from '@core/dialects/sql-syntax/registry';

/**
 * Wraps a statement in the dialect's EXPLAIN syntax. Returns null when the dialect can't explain the
 * statement, so callers can say so rather than sending broken SQL.
 */
export function buildExplainStatement(sql: string, dialect: DialectId): string | null {
  return getSqlSyntaxCapabilities(dialect).buildExplainStatement(sql);
}
