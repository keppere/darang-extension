import type { ReactNode } from 'react';
import { Input } from '@host/renderer/ui';

/** The line above a screen: what can be chosen and done there. */
export function ScreenBar({ children }: { readonly children: ReactNode }) {
  return (
    <div className="border-border-subtle @container flex min-h-9 shrink-0 flex-wrap items-center gap-1.5 border-b px-2 py-1">
      {children}
    </div>
  );
}

export function FilterBox({
  label,
  value,
  testId,
  onChange
}: {
  /** "Filter indexes". */
  readonly label: string;
  readonly value: string;
  readonly testId: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <div className="min-w-32 flex-1">
      <Input
        type="search"
        size="sm"
        aria-label={label}
        placeholder={label}
        data-testid={testId}
        spellCheck={false}
        value={value}
        onChange={event => onChange(event.target.value)}
      />
    </div>
  );
}
