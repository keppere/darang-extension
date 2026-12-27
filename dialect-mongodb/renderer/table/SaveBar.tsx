import { useEffect, useEffectEvent, type ReactNode } from 'react';
import { Pencil } from 'lucide-react';
import { Button } from '@host/renderer/ui';

interface SaveBarProps {
  /** Names the buttons for tests: `<testId>-save` and so on. */
  readonly testId: string;
  /** The tab is the one on screen: only then is Ctrl+S meant for it. */
  readonly isActive: boolean;
  readonly summary: string;
  readonly isSaving: boolean;
  /** Why it cannot be saved now. */
  readonly problem?: string;
  readonly canSave?: boolean;
  readonly onDiscard: () => void;
  readonly onSave: () => void;
  readonly onReview?: () => void;
  /** Where a save can take long enough to be stopped. */
  readonly onStop?: () => void;
  /** Above the line: what the last save left open. */
  readonly children?: ReactNode;
  /** Before the buttons. */
  readonly options?: ReactNode;
}

/** There only while something is not saved. */
export function SaveBar({
  testId,
  isActive,
  summary,
  isSaving,
  problem,
  canSave = true,
  onDiscard,
  onSave,
  onReview,
  onStop,
  children,
  options
}: SaveBarProps) {
  const isDisabled = isSaving || !canSave || problem !== undefined;
  const saveOnKey = useEffectEvent((event: KeyboardEvent) => {
    const isSave = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey;
    if (!isSave || event.key.toLowerCase() !== 's') return;
    event.preventDefault();
    if (isActive && !isDisabled) onSave();
  });
  useEffect(() => {
    const handler = (event: KeyboardEvent) => saveOnKey(event);
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);
  return (
    <div
      data-testid={`${testId}-bar`}
      className="bg-bg-surface border-border shrink-0 border-t text-xs"
    >
      {children}
      <div className="flex flex-wrap items-center gap-2 px-3 py-1.5">
        <Pencil size={13} className="text-warning shrink-0" aria-hidden="true" />
        <span className="text-warning-text min-w-0 flex-1 font-medium" role="status">
          {summary}
          {problem && <span className="text-error"> · {problem}</span>}
        </span>
        {options}
        {isSaving && onStop ? (
          <Button variant="secondary" size="sm" data-testid={`${testId}-stop`} onClick={onStop}>
            Stop
          </Button>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            data-testid={`${testId}-discard`}
            disabled={isSaving}
            onClick={onDiscard}
          >
            Discard
          </Button>
        )}
        {onReview && (
          <Button
            variant="secondary"
            size="sm"
            data-testid={`${testId}-review`}
            disabled={isSaving}
            onClick={onReview}
          >
            Review
          </Button>
        )}
        <Button
          variant="success"
          size="sm"
          title="Save (Ctrl+S)"
          data-testid={`${testId}-save`}
          loading={isSaving}
          disabled={isDisabled}
          onClick={onSave}
        >
          Save
        </Button>
      </div>
    </div>
  );
}
