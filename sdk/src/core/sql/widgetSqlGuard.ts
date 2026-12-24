import type { DialectId } from '@shared/types/connection.types';
import { assessDialectRead } from './dialectReadGuard';
import type { ReadOnlyVerdict } from './readOnlySqlGuard';

export type WidgetSqlVerdict = ReadOnlyVerdict;

/**
 * Assesses whether a query is strictly read-only and safe to run in a chart widget. On a dialect without SQL its own
 * guard decides; the rules below are the SQL ones.
 *
 * Rules:
 * 1. Empty or whitespace-only SQL is allowed (the runner skips empty widgets itself).
 * 2. Every statement from `splitStatements(sql, dialect)` must be allowed. The first blocked
 *    statement decides `reason`.
 * 3. EXPLAIN statements must explain a statement that is itself read-only.
 * 4. Top-level `SELECT ... INTO` is blocked.
 * 5. PRAGMAs must be in the read-only allowlist and have no `=`.
 * 6. Dangerous side-effecting functions are blocked.
 * 7. Statements classified as `write` or `destructive` by `assessSqlRisk` are blocked.
 *
 * Delegates to the unified `assessDialectRead` with the 'widget' profile.
 */
export function assessWidgetSql(sql: string, dialect: DialectId): WidgetSqlVerdict {
  return assessDialectRead(sql, dialect, 'widget');
}
