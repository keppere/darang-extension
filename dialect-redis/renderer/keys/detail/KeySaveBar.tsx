import { Pencil } from 'lucide-react';
import { Button } from '@host/renderer/ui';
import { changeCount, changesLabel, type RedisKeyDraft } from './redisKeyDraft';

interface KeySaveBarProps {
  readonly draft: RedisKeyDraft;
  /** Why it cannot be saved. */
  readonly problem?: string;
  readonly isSaving: boolean;
  readonly onDiscard: () => void;
  readonly onSave: () => void;
}

export function KeySaveBar({ draft, problem, isSaving, onDiscard, onSave }: KeySaveBarProps) {
  const isChanged = changeCount(draft) > 0;
  // An empty new row counts for nothing, and can still be taken back.
  const canDiscard = isChanged || draft.added.length > 0;
  return (
    <div
      data-testid="redis-key-save-bar"
      className="border-border bg-bg-surface flex shrink-0 items-center gap-2 border-t px-3 py-2 text-xs"
    >
      <Pencil
        size={12}
        aria-hidden="true"
        className={`shrink-0 ${isChanged ? 'text-warning' : 'text-text-muted'}`}
      />
      <span
        data-testid="redis-key-changes"
        className={`min-w-0 flex-1 truncate ${isChanged ? 'text-warning font-medium' : 'text-text-muted'}`}
      >
        {changesLabel(draft)}
        {problem && <span className="text-error"> · {problem}</span>}
      </span>
      <Button
        size="sm"
        variant="secondary"
        disabled={!canDiscard || isSaving}
        data-testid="redis-key-discard"
        onClick={onDiscard}
      >
        Discard
      </Button>
      <Button
        size="sm"
        variant="success"
        disabled={!isChanged || problem !== undefined}
        loading={isSaving}
        title="Save (Ctrl+S)"
        data-testid="redis-key-save"
        onClick={onSave}
      >
        Save
      </Button>
    </div>
  );
}
