import { getQueryExecutionCapabilities } from '@core/dialects/query-execution/registry';
import type { ReadOnlyGuardVerdict } from '@host/shared/dialects/core';
import type { QueryMode } from '@host/shared/dialects/queryExecution';
import { dialectCore, dialectLabel } from '@host/shared/dialects/registry';
import type { DialectId } from '@shared/types/connection.types';
import { assessReadOnlySql } from './readOnlySqlGuard';

/**
 * Whether a query only reads, whatever its language: the check for everything that runs without asking (widgets, the
 * assistant). SQL is judged by the SQL guard and any other mode by its pack's `readOnlyGuard`. A pack without a verdict
 * leaves the text to the SQL guard only where the dialect has SQL; a dialect without SQL is refused, since the SQL guard
 * would misread its language (`SELECT` may be a command of its own there).
 */
export function assessDialectRead(
  text: string,
  dialect: DialectId,
  profile: 'strict-single' | 'widget',
  mode?: QueryMode
): ReadOnlyGuardVerdict {
  const { queryModes, defaultQueryMode } = getQueryExecutionCapabilities(dialect);
  const hasSql = queryModes.includes('sql');
  const asked = mode ?? defaultQueryMode;
  const effective = asked === 'sql' && !hasSql ? defaultQueryMode : asked;
  const verdict =
    effective === 'sql' ? undefined : dialectCore(dialect)?.readOnlyGuard?.(text, effective);
  if (verdict) return verdict;
  if (hasSql) return assessReadOnlySql(text, dialect, profile);
  return {
    allowed: false,
    reason: `Darang cannot tell whether this ${dialectLabel(dialect)} query only reads, so it was not run.`
  };
}
