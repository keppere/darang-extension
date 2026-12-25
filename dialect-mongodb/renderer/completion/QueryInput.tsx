import type { KeyboardEvent } from 'react';
import { Input } from '@host/renderer/ui';
import { CompletionList } from './CompletionList';
import { useQueryCompletion, type CompletionSource } from './useQueryCompletion';

export interface QueryInputProps {
  readonly text: string;
  /** It grows with its text up to this height, wrapped lines included. */
  readonly maxRows: number;
  /** Names the field for assistive technology, and above it with `showsLabel`. */
  readonly label: string;
  readonly showsLabel?: boolean;
  readonly placeholder?: string;
  readonly testId: string;
  /** The element that says what is wrong; absent when nothing is. */
  readonly problemId: string | undefined;
  readonly readOnly?: boolean;
  /** Absent where no field can be named. */
  readonly completion?: CompletionSource;
  readonly onChange: (text: string) => void;
  /** Without it, Enter starts a new line. */
  readonly onEnter?: () => void;
}

/** A field for shell syntax, with the names of the collection's fields as suggestions. */
export function QueryInput({
  text,
  maxRows,
  label,
  showsLabel,
  placeholder,
  testId,
  problemId,
  readOnly,
  completion,
  onChange,
  onEnter
}: QueryInputProps) {
  const { listId, items, chosen, accept, close, takesKey, fieldProps } = useQueryCompletion(
    text,
    onChange,
    completion
  );
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (takesKey(event)) {
      event.preventDefault();
      return;
    }
    if (!onEnter || event.key !== 'Enter' || event.shiftKey) return;
    if (event.nativeEvent.isComposing) return;
    event.preventDefault();
    close();
    onEnter();
  };
  return (
    <div className="relative">
      <Input
        {...fieldProps}
        multiline
        rows={1}
        style={{ maxHeight: `calc(${maxRows}lh + 1rem)` }}
        size="sm"
        label={showsLabel ? label : undefined}
        aria-label={label}
        aria-invalid={problemId !== undefined}
        aria-describedby={problemId}
        data-testid={testId}
        value={text}
        placeholder={placeholder}
        readOnly={readOnly}
        spellCheck={false}
        className={`field-sizing-content resize-none font-mono! ${problemId ? 'border-error!' : ''}`}
        onKeyDown={handleKeyDown}
      />
      {items.length > 0 && (
        <CompletionList id={listId} items={items} chosen={chosen} onAccept={accept} />
      )}
    </div>
  );
}
