import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { OpenValue } from './useDocumentEditing';

const MAX_HEIGHT = 220;

interface ValueInputProps {
  readonly value: OpenValue;
  readonly label: string;
  /** Gives the reason when the text is refused. */
  readonly onCommit: (text: string) => string | undefined;
  readonly onClose: () => void;
}

/** A value edited where it stands in the tree, with the keys of the table's cells. */
export function ValueInput({ value, label, onCommit, onClose }: ValueInputProps) {
  const [text, setText] = useState(value.text);
  const [problem, setProblem] = useState<string>();
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const choicesRef = useRef<HTMLSelectElement>(null);
  const isDone = useRef(false);

  useEffect(() => {
    boxRef.current?.focus({ preventScroll: true });
    boxRef.current?.select();
    choicesRef.current?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    box.style.height = '0';
    box.style.height = `${Math.min(MAX_HEIGHT, box.scrollHeight + 2)}px`;
  }, [text]);

  const close = () => {
    // Taking the box away moves the focus, which would commit it again.
    isDone.current = true;
    onClose();
  };
  const finish = (next = text) => {
    if (isDone.current) return;
    const refusal = value.isReadOnly || next === value.text ? undefined : onCommit(next);
    setProblem(refusal);
    if (refusal === undefined) close();
  };
  const handleKeyDown = (event: KeyboardEvent) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    const ends = event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey);
    if (!ends && event.key !== 'Escape') return;
    event.preventDefault();
    if (ends) finish();
    else close();
  };

  if (value.choices && !value.isReadOnly) {
    return (
      <select
        ref={choicesRef}
        data-keeps-escape
        aria-label={label}
        className="border-accent bg-bg-base text-text-primary min-w-24 rounded border font-mono text-xs"
        value={text}
        onChange={event => finish(event.target.value)}
        onBlur={() => finish()}
        onKeyDown={handleKeyDown}
      >
        {!value.choices.includes(text) && <option value={text}>{text}</option>}
        {value.choices.map(choice => (
          <option key={choice}>{choice}</option>
        ))}
      </select>
    );
  }
  return (
    <span className="relative h-5 min-w-0 flex-1" data-keeps-escape>
      <span
        className={`bg-bg-base absolute inset-x-0 top-0 z-10 rounded border shadow-md ${problem ? 'border-error' : 'border-accent'}`}
      >
        <textarea
          ref={boxRef}
          rows={1}
          spellCheck={false}
          data-testid="mongo-value-input"
          aria-label={label}
          aria-invalid={problem !== undefined}
          readOnly={value.isReadOnly}
          className="text-text-primary block w-full resize-none border-0 bg-transparent px-1.5 py-0.5 font-mono text-xs leading-4 break-all whitespace-pre-wrap outline-none"
          value={text}
          onChange={event => {
            setText(event.target.value);
            setProblem(undefined);
          }}
          onBlur={() => finish()}
          onKeyDown={handleKeyDown}
        />
        {problem && (
          <span
            role="alert"
            className="border-error text-error block border-t px-1.5 py-0.5 font-sans text-xs"
          >
            {problem}
          </span>
        )}
      </span>
    </span>
  );
}
