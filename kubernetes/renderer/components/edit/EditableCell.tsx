import { useState, type ReactNode } from 'react';
import { RotateCcw } from 'lucide-react';
import { Button } from '@host/renderer/ui';
import { formatInput } from '@ext/kubernetes/renderer/editing';
import type { OverviewEdit } from '@ext/kubernetes/renderer/overview/types';
import { EditInput } from './EditInput';
import { useOverviewEdit } from './editContext';

/**
 * One value that can be changed in place: a double click (or Enter or F2 on it) opens its input, committing puts the new
 * value in the page's draft, and a value with an unsaved edit shows it with a dot and a button to take it back. Without an
 * edit controller, for a locked value, or while editing is off, it is just the text.
 */
export function EditableCell({
  edit,
  display,
  label,
  mono
}: {
  edit: OverviewEdit;
  display: ReactNode;
  /** The name of the value (`Replicas`), used in the accessible names. */
  label: string;
  mono?: boolean;
}) {
  const controller = useOverviewEdit();
  const [editing, setEditing] = useState(false);

  if (!controller) return <>{display}</>;
  if (edit.lockedReason) return <span title={edit.lockedReason}>{display}</span>;
  if (!controller.enabled) return <span title={controller.disabledReason}>{display}</span>;

  if (editing) {
    return (
      <EditInput
        control={edit.control}
        clearable={edit.clearable}
        initial={formatInput(edit.control, controller.valueAt(edit.path))}
        label={label}
        onCommit={value => {
          controller.set({ path: edit.path, control: edit.control }, value);
          setEditing(false);
        }}
        onCancel={() => setEditing(false)}
      />
    );
  }

  const dirty = controller.isDirty(edit.path);
  const conflict = dirty && controller.isConflict(edit.path);
  const shown = dirty ? formatInput(edit.control, controller.valueAt(edit.path)) || '—' : null;

  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        role="button"
        tabIndex={0}
        aria-label={`Edit ${label}`}
        aria-description={formatInput(edit.control, controller.valueAt(edit.path)) || undefined}
        title={
          conflict ? 'The cluster changed this after you started editing' : 'Double-click to edit'
        }
        className={`hover:bg-bg-hover cursor-text rounded-sm ${mono ? 'font-mono' : ''} ${
          dirty ? 'text-accent' : edit.unset ? 'text-text-muted' : ''
        } ${conflict ? 'text-warning' : ''}`}
        onDoubleClick={() => setEditing(true)}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === 'F2') {
            e.preventDefault();
            setEditing(true);
          }
        }}
      >
        {dirty ? shown : display}
      </span>
      {dirty && (
        <>
          <span aria-hidden="true" className="bg-accent inline-block h-1.5 w-1.5 rounded-full" />
          <Button
            variant="icon"
            size="sm"
            aria-label={`Revert ${label}`}
            title="Take this edit back"
            onClick={() => controller.revert(edit.path)}
          >
            <RotateCcw size={11} />
          </Button>
        </>
      )}
    </span>
  );
}
