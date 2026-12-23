import { useState, useEffect, useRef } from 'react';
import { Input } from '@host/renderer/ui';

interface MaxRowsOptionProps {
  maxRows?: number;
  setMaxRows?: (val: number | undefined) => void;
}

export function MaxRowsOption({ maxRows: value, setMaxRows }: MaxRowsOptionProps) {
  const setValue = setMaxRows ?? (() => {});

  const [text, setText] = useState<string>(value !== undefined ? String(value) : '');
  const lastCommittedRef = useRef<number | undefined>(value);

  // A new value from outside replaces the text being edited.
  const [syncedValue, setSyncedValue] = useState(value);
  if (syncedValue !== value) {
    setSyncedValue(value);
    setText(value !== undefined ? String(value) : '');
  }
  useEffect(() => {
    lastCommittedRef.current = value;
  }, [value]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    // Whole numbers only (reject non-numeric text)
    if (raw === '' || /^\d+$/.test(raw)) {
      setText(raw);
    }
  };

  const handleBlur = () => {
    const trimmed = text.trim();
    if (trimmed === '') {
      setText('');
      if (lastCommittedRef.current !== undefined) {
        lastCommittedRef.current = undefined;
        setValue(undefined);
      }
      return;
    }

    const parsed = parseInt(trimmed, 10);
    if (isNaN(parsed)) {
      setText(lastCommittedRef.current !== undefined ? String(lastCommittedRef.current) : '');
      return;
    }

    const clamped = Math.min(100_000, Math.max(1, parsed));
    setText(String(clamped));
    if (lastCommittedRef.current !== clamped) {
      lastCommittedRef.current = clamped;
      setValue(clamped);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      (e.target as HTMLInputElement).blur();
    }
  };

  return (
    <Input
      label="Max rows"
      hint="Rows kept per run. A larger result is cut and marked as truncated."
      placeholder="10,000 (default)"
      value={text}
      onChange={handleChange}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
      type="text"
      inputMode="numeric"
    />
  );
}
