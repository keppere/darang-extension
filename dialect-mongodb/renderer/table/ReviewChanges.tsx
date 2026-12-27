import { useState } from 'react';
import { Button, Dialog, SegmentedControl } from '@host/renderer/ui';

export interface ReviewedChange {
  readonly id: string;
  readonly title: string;
  readonly problem?: string;
  readonly command: string;
}

type ReviewView = 'changes' | 'commands';

const VIEWS: { value: ReviewView; label: string }[] = [
  { value: 'changes', label: 'Changes' },
  { value: 'commands', label: 'Commands' }
];

/** Everything a screen has not saved yet, and the commands its save runs. */
export function ReviewChanges({
  testId,
  changes,
  isSaving,
  canSave,
  onDiscard,
  onSave,
  onClose
}: {
  readonly testId: string;
  readonly changes: readonly ReviewedChange[];
  readonly isSaving: boolean;
  readonly canSave: boolean;
  readonly onDiscard: (id: string) => void;
  readonly onSave: () => void;
  readonly onClose: () => void;
}) {
  const [view, setView] = useState<ReviewView>('changes');
  return (
    <Dialog
      isOpen
      size="xl"
      title="Review Changes"
      headerRight={
        <SegmentedControl
          size="sm"
          ariaLabel="Show"
          value={view}
          options={VIEWS}
          onChange={setView}
        />
      }
      onClose={onClose}
    >
      <Dialog.Body className="min-h-60">
        {changes.length === 0 && (
          <p className="text-text-secondary m-0 text-sm">There is nothing left to save.</p>
        )}
        {view === 'commands' && changes.length > 0 && (
          <pre
            data-testid={`${testId}-commands`}
            className="text-text-primary bg-bg-surface border-border-subtle m-0 rounded border p-2 font-mono text-xs break-words whitespace-pre-wrap select-text"
          >
            {changes.map(({ command }) => command).join('\n')}
          </pre>
        )}
        {view === 'changes' &&
          changes.map(({ id, title, problem }) => (
            <div
              key={id}
              data-testid={`${testId}-change`}
              className="border-border-subtle flex items-center gap-2 rounded border px-2 py-1 text-xs"
            >
              <span className="text-text-primary min-w-0 flex-1 wrap-anywhere">
                {title}
                {problem && <span className="text-error"> · {problem}</span>}
              </span>
              <Button variant="ghost" size="sm" disabled={isSaving} onClick={() => onDiscard(id)}>
                Undo
              </Button>
            </div>
          ))}
      </Dialog.Body>
      <Dialog.Footer>
        <Button variant="secondary" size="sm" onClick={onClose}>
          Close
        </Button>
        <Button
          variant="success"
          size="sm"
          data-testid={`${testId}-save`}
          loading={isSaving}
          disabled={!canSave || isSaving || changes.length === 0}
          onClick={onSave}
        >
          Save
        </Button>
      </Dialog.Footer>
    </Dialog>
  );
}
