import { useState, type KeyboardEvent } from 'react';
import { Input } from '@host/renderer/ui';

export interface NameFieldProps {
  label: string;
  name: string;
  onRename: (name: string) => void;
}

/** The name is taken over when the field is left: the tree and the tab would follow every letter. */
export function NameField({ label, name, onRename }: NameFieldProps) {
  const [draft, setDraft] = useState<string>();
  const commit = () => {
    if (draft !== undefined) onRename(draft);
    setDraft(undefined);
  };
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter') commit();
    if (event.key === 'Escape') setDraft(undefined);
  };
  return (
    <Input
      size="sm"
      aria-label={label}
      data-testid="http-request-name"
      value={draft ?? name}
      onChange={event => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={handleKeyDown}
    />
  );
}
