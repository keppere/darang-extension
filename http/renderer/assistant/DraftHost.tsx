import { ChecksDraftDialog } from './ChecksDraftDialog';
import { useDrafts } from './drafts.store';
import { ScriptDraftDialog } from './ScriptDraftDialog';

/** Shows what the assistant proposes, one after the other. */
export function DraftHost() {
  const waiting = useDrafts(s => s.waiting[0]);
  if (!waiting) return null;
  const { id, draft, answer } = waiting;
  return draft.kind === 'checks' ? (
    <ChecksDraftDialog key={id} draft={draft} onAnswer={answer} />
  ) : (
    <ScriptDraftDialog key={id} draft={draft} onAnswer={answer} />
  );
}
