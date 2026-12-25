import type { ReactNode } from 'react';
import { TriangleAlert } from 'lucide-react';

/** Something about a reply that the user should not miss. */
export function Notice({ children }: { children: ReactNode }) {
  return (
    <div
      role="note"
      className="bg-warning-subtle border-warning-border text-text-primary flex shrink-0 items-start gap-2 border-b px-3 py-2 text-xs"
    >
      <TriangleAlert size={13} aria-hidden className="text-warning mt-0.5 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </div>
  );
}
