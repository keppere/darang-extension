import type { QueryModeDestructiveConfirmText } from '@host/renderer/dialects';
import { assessDslRisk } from './dslRisk';

/**
 * Returns confirmation copy when a Query DSL request is classified as
 * destructive (DELETE, `_delete_by_query`, `_bulk`, closing an index,
 * cluster-level settings changes), or null when no prompt is needed.
 */
export function getDslDestructiveConfirmText(
  dslText: string
): QueryModeDestructiveConfirmText | null {
  const { risk, method, path } = assessDslRisk(dslText);
  if (risk !== 'destructive') return null;
  return {
    title: 'Run Destructive Request?',
    productionTitle: 'Destructive Request on Production',
    scope: `This request is a ${method} to /${path}.`,
    body: 'It can permanently delete an index, delete or overwrite documents matching a query, or change cluster-level settings.'
  };
}
