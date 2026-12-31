import type { QueryModeDestructiveConfirmText } from '@host/renderer/dialects';
import { assessDslRisk, changesOnlyHarmlessSettings } from './dslRisk';

/** What to ask before a destructive request, or null when it runs without a question. */
export function getDslDestructiveConfirmText(
  dslText: string
): QueryModeDestructiveConfirmText | null {
  const { risk, method, path } = assessDslRisk(dslText);
  if (risk !== 'destructive') return null;
  const scope = `This request is a ${method} to /${path}.`;
  if (changesOnlyHarmlessSettings(dslText)) {
    return {
      title: 'Change Index Settings?',
      productionTitle: 'Index Settings on Production',
      scope,
      body: 'It changes the settings of every index it names. The old values can be set again.',
      changesNothing: true
    };
  }
  return {
    title: 'Run Destructive Request?',
    productionTitle: 'Destructive Request on Production',
    scope,
    body: 'It can permanently delete an index, delete, change or replace documents, or change the settings of an index or the cluster.'
  };
}
