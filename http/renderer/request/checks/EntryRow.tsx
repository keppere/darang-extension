import type { ReactNode } from 'react';
import { Trash2 } from 'lucide-react';
import { Button, Checkbox } from '@host/renderer/ui';

interface EntryRowProps {
  /** What the row is, for its buttons. */
  what: string;
  /** Absent for an entry this version cannot turn off. */
  onToggle?: (isEnabled: boolean) => void;
  isEnabled: boolean;
  onRemove: () => void;
  problem?: string;
  note?: string;
  testId: string;
  /** What does not fit in the row, under it. */
  below?: ReactNode;
  children: ReactNode;
}

/** One check or captured value: on or off, its fields, and what is wrong with it. */
export function EntryRow({
  what,
  onToggle,
  isEnabled,
  onRemove,
  problem,
  note,
  testId,
  below,
  children
}: EntryRowProps) {
  return (
    <li className="flex flex-col gap-0.5" data-testid={testId}>
      <div className={`flex items-center gap-1 ${isEnabled ? '' : 'opacity-60'}`}>
        <div className="w-6 shrink-0">
          {onToggle && (
            <Checkbox
              aria-label={`Use ${what}`}
              checked={isEnabled}
              onChange={event => onToggle(event.target.checked)}
            />
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">{children}</div>
        <Button
          variant="icon"
          size="sm"
          title="Remove"
          aria-label={`Remove ${what}`}
          onClick={onRemove}
        >
          <Trash2 size={13} />
        </Button>
      </div>
      {below}
      {problem !== undefined && <p className="text-error pl-7 text-xs">{problem}</p>}
      {note !== undefined && <p className="text-warning-text pl-7 text-xs">{note}</p>}
    </li>
  );
}
