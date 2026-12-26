import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Button, Input } from '@host/renderer/ui';

interface NameEditorProps {
  name: string;
  /** With the name it is left with, or nothing when the user gave up. `isByKey`: the focus is still here. */
  onDone: (name: string | undefined, isByKey: boolean) => void;
}

function NameEditor({ name, onDone }: NameEditorProps) {
  const field = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(name);
  /** Taking the field away can blur it once more. */
  const isDone = useRef(false);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  const finish = (next: string | undefined, isByKey: boolean) => {
    if (isDone.current) return;
    isDone.current = true;
    onDone(next, isByKey);
  };
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    finish(event.key === 'Enter' ? draft : undefined, true);
  };
  return (
    <div className="w-64 min-w-0">
      <Input
        ref={field}
        size="sm"
        aria-label="Request name"
        value={draft}
        onChange={event => setDraft(event.target.value)}
        onBlur={() => finish(draft, false)}
        onKeyDown={handleKeyDown}
      />
    </div>
  );
}

export interface RequestNameProps {
  name: string;
  title: string;
  /** An empty name is none. */
  onRename: (name: string) => void;
}

/** The name of a request, edited where it stands: by a double click, or by Enter or F2 while it has the focus. */
export function RequestName({ name, title, onRename }: RequestNameProps) {
  const [isEditing, setIsEditing] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const wasLeftByKey = useRef(false);
  useEffect(() => {
    if (isEditing || !wasLeftByKey.current) return;
    wasLeftByKey.current = false;
    button.current?.focus();
  }, [isEditing]);

  if (isEditing) {
    return (
      <NameEditor
        name={name}
        onDone={(next, isByKey) => {
          wasLeftByKey.current = isByKey;
          setIsEditing(false);
          if (next !== undefined) onRename(next);
        }}
      />
    );
  }
  return (
    <Button
      ref={button}
      variant="ghost"
      size="sm"
      className="text-text-primary min-w-0 px-1.5 font-semibold"
      data-testid="http-request-name"
      title={title}
      aria-description="Enter or F2 renames it"
      onDoubleClick={() => setIsEditing(true)}
      // A key, or assistive technology: a single click of the pointer does nothing.
      onClick={event => event.detail === 0 && setIsEditing(true)}
      onKeyDown={event => event.key === 'F2' && setIsEditing(true)}
    >
      <span className="truncate">{name}</span>
    </Button>
  );
}
