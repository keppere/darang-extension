// ──────────────────────────────────────────────
// insightsParts.tsx: what the Insights and the Logs & Queries tabs have in common: what stands in for an answer that is not
// there, figures, and texts of numbers.
// ──────────────────────────────────────────────

import type { ReactNode } from 'react';
import { Button, LogoLoader } from '@host/renderer/ui';
import { CentredMessage, ConnectButton, Notice } from '../documents/DocumentsNotices';
import type { PolledRead } from './usePolledRead';

/** What was read, under a line that says so when it is old; or why there is nothing yet. */
export function ReadingBody<V>({
  testId,
  connectionId,
  failure,
  reading,
  children
}: {
  readonly testId: string;
  readonly connectionId: string;
  /** The title of the message when nothing could be read. */
  readonly failure: string;
  readonly reading: PolledRead<V>;
  readonly children: (value: V) => ReactNode;
}) {
  const { value, error, isConnected, isLoading, reload } = reading;
  if (value !== undefined) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {!isConnected && (
          <Notice testId={`${testId}-disconnected`} tone="warning">
            Disconnected. This was read before.
            <ConnectButton connectionId={connectionId} />
          </Notice>
        )}
        {isConnected && error && (
          <Notice testId={`${testId}-error`} tone="error">
            {error} This was read before.
          </Notice>
        )}
        <div className="flex min-h-0 flex-1 flex-col" aria-busy={isLoading}>
          {children(value)}
        </div>
      </div>
    );
  }
  if (!isConnected) {
    return (
      <div className="min-h-0 flex-1">
        <CentredMessage testId={`${testId}-disconnected`} title="Not connected">
          <ConnectButton connectionId={connectionId} />
        </CentredMessage>
      </div>
    );
  }
  if (error && !isLoading) {
    return (
      <div className="min-h-0 flex-1">
        <CentredMessage testId={`${testId}-error`} title={failure}>
          <p role="alert" className="text-error m-0 max-w-xl break-words">
            {error}
          </p>
          <Button variant="secondary" size="sm" onClick={reload}>
            Retry
          </Button>
        </CentredMessage>
      </div>
    );
  }
  return (
    <div
      className="flex min-h-0 flex-1 items-center justify-center"
      data-testid={`${testId}-loading`}
    >
      <LogoLoader size="md" />
    </div>
  );
}

export function Figures({ children }: { readonly children: ReactNode }) {
  return (
    <dl className="m-0 grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-2">{children}</dl>
  );
}

export function Figure({
  testId,
  label,
  value,
  note
}: {
  readonly testId: string;
  readonly label: string;
  readonly value: string;
  readonly note?: ReactNode;
}) {
  return (
    <div
      data-testid={testId}
      className="bg-bg-surface border-border flex flex-col gap-0.5 rounded-md border px-3 py-2"
    >
      <dt className="text-text-secondary text-xs">{label}</dt>
      <dd className="text-text-primary m-0 text-base font-semibold tabular-nums">{value}</dd>
      {note && <dd className="text-text-muted m-0 text-xs">{note}</dd>}
    </div>
  );
}

export const rateText = (perSecond: number) =>
  perSecond > 0 && perSecond < 10
    ? perSecond.toFixed(1)
    : Math.round(perSecond).toLocaleString('en-US');

export function millisText(ms: number): string {
  if (ms < 1_000) return `${ms < 10 ? Number(ms.toFixed(1)) : Math.round(ms)} ms`;
  return `${(ms / 1_000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}
