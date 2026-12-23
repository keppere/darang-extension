import { useRef, useState } from 'react';
import { Input, Select } from '@host/renderer/ui';
import { parseInput } from '@ext/kubernetes/renderer/editing';
import type { EditControl } from '@ext/kubernetes/renderer/overview/types';

export interface EditInputProps {
  control: EditControl;
  clearable?: boolean;
  /** The text the input starts with (`formatInput` of the current value). */
  initial: string;
  /** The accessible name of the input. */
  label: string;
  /** The typed value (or `REMOVE`): the input is done. */
  onCommit: (value: unknown) => void;
  onCancel: () => void;
}

const UNSET = '__unset__';

/**
 * The input an editable value opens into, whatever the control: a text box (Enter or leaving it commits, Esc cancels), a text area
 * for lists and multi-line text (Ctrl+Enter commits), a choice for a flag or an enum (choosing commits). A value that does not
 * parse keeps the input open with the reason under it.
 */
export function EditInput({
  control,
  clearable,
  initial,
  label,
  onCommit,
  onCancel
}: EditInputProps) {
  const [text, setText] = useState(initial);
  const [error, setError] = useState('');
  /** Set once the input is finished, so leaving it after Esc or Enter does not commit a second time. */
  const done = useRef(false);

  const commit = (raw: string) => {
    if (done.current) return;
    const result = parseInput(control, raw, { clearable });
    if (!result.ok) {
      setError(result.message);
      return;
    }
    done.current = true;
    onCommit(result.value);
  };
  const cancel = () => {
    if (done.current) return;
    done.current = true;
    onCancel();
  };

  if (control.type === 'bool' || control.type === 'enum') {
    const choices = control.type === 'bool' ? ['true', 'false'] : control.options;
    const options = [
      ...(clearable ? [{ value: UNSET, label: '(not set)' }] : []),
      ...choices.map(c => ({ value: c, label: c }))
    ];
    return (
      // Choosing commits; Escape (once the list is closed) leaves without a change, as it does in a text box.
      <div
        onKeyDown={e => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            cancel();
          }
        }}
      >
        <Select
          size="sm"
          aria-label={label}
          options={options}
          value={text === '' && clearable ? UNSET : text}
          onChange={e => commit(e.target.value === UNSET ? '' : e.target.value)}
        />
      </div>
    );
  }

  const multiline =
    control.type === 'stringList' || (control.type === 'string' && !!control.multiline);
  const placeholder =
    control.type === 'stringList'
      ? 'One per line'
      : control.type === 'string'
        ? control.placeholder
        : undefined;

  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <Input
        size="sm"
        autoFocus
        multiline={multiline}
        rows={multiline ? 3 : undefined}
        aria-label={label}
        placeholder={placeholder}
        value={text}
        error={error || undefined}
        onChange={e => {
          setText(e.target.value);
          setError('');
        }}
        onKeyDown={e => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            cancel();
          } else if (e.key === 'Enter' && (!multiline || e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            commit(text);
          }
        }}
        onBlur={() => commit(text)}
      />
      {error && (
        <span role="alert" className="text-error text-[11px]">
          {error}
        </span>
      )}
    </div>
  );
}
