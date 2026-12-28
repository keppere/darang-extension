import type { Dispatch } from 'react';
import { hostDialogs } from '@host/renderer/dialogs';
import {
  confirmationsOf,
  type DocumentsAction,
  type DocumentsState,
  type QueryDraft
} from './documentsState';

/** Runs what is typed, or `change` on top of it, once the user agreed to what has to be agreed to. */
export async function runQuery(
  { draft, info }: Pick<DocumentsState, 'draft' | 'info'>,
  dispatch: Dispatch<DocumentsAction>,
  change: Pick<Partial<QueryDraft>, 'sort'> = {}
): Promise<void> {
  const next = { ...draft, ...change };
  const runsUnasked = info.kind === 'known' && info.info.runsUnasked;
  const reasons = runsUnasked ? [] : confirmationsOf(next);
  if (reasons.length > 0) {
    const mayRun = await hostDialogs.confirm({
      title: 'Run this query?',
      message: reasons.join(' '),
      confirmText: 'Run'
    });
    if (!mayRun) return;
  }
  if (change.sort !== undefined) dispatch({ type: 'edit', field: 'sort', text: change.sort });
  dispatch({ type: 'run' });
}
