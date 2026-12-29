import type { QueryModeDestructiveConfirmText } from '@host/renderer/dialects';
import { assessDslRisk } from './dslRisk';

/** What to ask before a destructive request, or null when it runs without a question. */
export function getDslDestructiveConfirmText(
  dslText: string
): QueryModeDestructiveConfirmText | null {
  const { risk, method, path } = assessDslRisk(dslText);
  if (risk !== 'destructive') return null;
  return {
    title: 'Run Destructive Request?',
    productionTitle: 'Destructive Request on Production',
    scope: `This request is a ${method} to /${path}.`,
    body: 'It can permanently delete an index, delete, change or replace documents, or change the settings of an index or the cluster.'
  };
}
