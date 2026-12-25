import { useState } from 'react';
import { Input } from '@host/renderer/ui';

interface DraftNumberInputProps {
  /** The stored value as text; shown whenever the field is not being edited. */
  value: string;
  /** Called with what was typed, on every change. The stored value may differ from it (a bound, a default). */
  onType: (text: string) => void;
  label?: string;
  'aria-label'?: string;
  min?: string;
  max?: string;
  className?: string;
}

/**
 * A number field that keeps the typed text until it loses focus, so a value the caller corrects (clamps, or replaces with a
 * default when empty) does not rewrite the text under the cursor: "50" can be typed into a field that starts at 10.
 */
export function DraftNumberInput({ value, onType, ...props }: DraftNumberInputProps) {
  const [draft, setDraft] = useState<string>();
  return (
    <Input
      {...props}
      type="number"
      value={draft ?? value}
      onChange={e => {
        setDraft(e.target.value);
        onType(e.target.value);
      }}
      onBlur={() => setDraft(undefined)}
    />
  );
}
