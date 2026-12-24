// ──────────────────────────────────────────────
// topologyParts.tsx: what the views of the Topology tab are made of: sections, tables, states and bars.
// ──────────────────────────────────────────────

import { useId, type ReactNode } from 'react';
import { CircleAlert, CircleCheck, CircleHelp, Info, CircleX, Lock } from 'lucide-react';
import type { CutList } from '@ext/dialect-mongodb/shared/topologyOps';

export const UNKNOWN = '–';

export const countText = (count: number) => count.toLocaleString('en-US');
export const timeText = (ms: number) => new Date(ms).toLocaleString();

/** `The first 100 of 2,431`, or nothing when the list is whole. */
export function cutText({ items, total }: CutList<unknown>, which = 'first'): string | undefined {
  if (items.length >= total) return undefined;
  return `The ${which} ${countText(items.length)} of ${countText(total)}`;
}

export function Section({
  testId,
  title,
  note,
  problem,
  children
}: {
  readonly testId: string;
  readonly title: string;
  readonly note?: ReactNode;
  /** Why there is nothing to show, instead of the children. */
  readonly problem?: string;
  readonly children?: ReactNode;
}) {
  const headingId = useId();
  return (
    <section data-testid={testId} aria-labelledby={headingId} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h3 id={headingId} className="text-text-primary m-0 text-sm font-semibold">
          {title}
        </h3>
        {note && <span className="text-text-secondary text-xs">{note}</span>}
      </div>
      {problem ? <Problem>{problem}</Problem> : children}
    </section>
  );
}

/** A part that could not be read, which is no error of the tab. */
export function Problem({ children }: { readonly children: ReactNode }) {
  return (
    <p
      data-testid="mongo-topology-problem"
      className="text-text-secondary m-0 flex items-start gap-1.5 text-xs"
    >
      <Lock size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </p>
  );
}

export function DataTable({
  headings,
  children
}: {
  readonly headings: readonly string[];
  readonly children: ReactNode;
}) {
  return (
    <div className="bg-bg-surface border-border overflow-x-auto rounded-md border">
      <table className="w-full border-collapse text-left text-xs">
        <thead>
          <tr className="text-text-secondary border-border border-b">
            {headings.map(heading => (
              <th key={heading} scope="col" className="px-3 py-1.5 font-medium whitespace-nowrap">
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="[&>tr:last-child]:border-b-0">{children}</tbody>
      </table>
    </div>
  );
}

export const ROW_CLASS = 'border-border border-b align-top';
export const CELL_CLASS = 'px-3 py-2';

/** A name kept whole until it is very long: a narrow table scrolls rather than break a host in two. */
export function LongName({ children }: { readonly children: ReactNode }) {
  return <span className="inline-block max-w-60 font-mono wrap-break-word">{children}</span>;
}

export type StateTone = 'good' | 'attention' | 'bad' | 'unknown' | 'info';

const STATE_ICONS = {
  good: { Icon: CircleCheck, className: 'text-success' },
  attention: { Icon: CircleAlert, className: 'text-warning' },
  bad: { Icon: CircleX, className: 'text-error' },
  unknown: { Icon: CircleHelp, className: 'text-text-muted' },
  info: { Icon: Info, className: 'text-text-muted' }
} as const;

/** A state in words, with an icon of its own shape for each tone. */
export function StateLabel({
  tone,
  children
}: {
  readonly tone: StateTone;
  readonly children: ReactNode;
}) {
  const { Icon, className } = STATE_ICONS[tone];
  return (
    <span className="text-text-primary inline-flex items-center gap-1.5 whitespace-nowrap">
      <Icon size={14} className={`shrink-0 ${className}`} aria-hidden="true" />
      {children}
    </span>
  );
}

const BAR_COLOURS = { chunks: 'bg-(--color-chart-1)', data: 'bg-(--color-chart-4)' } as const;

/** Decorative: the numbers stand beside it. */
export function ShareBar({
  share,
  of
}: {
  /** From 0 to 1. */
  readonly share: number;
  readonly of: keyof typeof BAR_COLOURS;
}) {
  return (
    <span aria-hidden="true" className="bg-bg-active block h-2 w-full overflow-hidden rounded-sm">
      <span
        data-testid={`mongo-share-${of}`}
        className={`block h-full ${BAR_COLOURS[of]}`}
        style={{ width: `${(share * 100).toFixed(1)}%` }}
      />
    </span>
  );
}

export function percentText(share: number): string {
  if (share > 0 && share < 0.01) return '< 1%';
  return `${Math.round(share * 100)}%`;
}
