// ──────────────────────────────────────────────
// insightsParts.tsx: what the Insights and the Logs & Queries tabs have in common: the refresh controls, what stands in for
// an answer that is not there, figures, and the text of a command.
// ──────────────────────────────────────────────

import { useState, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button, LogoLoader, Select } from '@host/renderer/ui';
import { CentredMessage, ConnectButton, Notice } from '../documents/DocumentsNotices';
import type { PolledRead } from './usePolledRead';

const REFRESH_OPTIONS = [
  { value: 0, label: 'Refresh by hand' },
  { value: 2, label: 'Every 2 seconds' },
  { value: 5, label: 'Every 5 seconds' },
  { value: 10, label: 'Every 10 seconds' },
  { value: 30, label: 'Every 30 seconds' },
  { value: 60, label: 'Every minute' }
];

export function Toolbar({ children }: { readonly children: ReactNode }) {
  return (
    <div className="border-border-subtle flex flex-wrap items-center gap-3 border-b px-3 py-1.5">
      {children}
    </div>
  );
}

export function RefreshControls({
  testId,
  reading,
  refreshSecs,
  onRefreshSecs,
  onReload
}: {
  readonly testId: string;
  readonly reading: Omit<PolledRead<unknown>, 'value'>;
  readonly refreshSecs: number;
  readonly onRefreshSecs: (seconds: number) => void;
  readonly onReload: () => void;
}) {
  const { readAtMs, isConnected, isLoading } = reading;
  // A read that nobody asked for just now does not show on the button.
  const isAwaited = isLoading && readAtMs !== undefined && refreshSecs === 0;
  return (
    <div className="ml-auto flex shrink-0 items-center gap-2">
      {readAtMs !== undefined && (
        <span
          data-testid={`${testId}-read-at`}
          className="text-text-muted text-xs whitespace-nowrap tabular-nums"
        >
          Read at {new Date(readAtMs).toLocaleTimeString()}
        </span>
      )}
      <div className="w-40">
        <Select
          size="sm"
          aria-label="Automatic refresh"
          data-testid={`${testId}-interval`}
          options={REFRESH_OPTIONS}
          value={refreshSecs}
          onChange={event => onRefreshSecs(Number(event.target.value))}
        />
      </div>
      <Button
        variant="secondary"
        size="sm"
        data-testid={`${testId}-refresh`}
        loading={isAwaited}
        disabled={!isConnected || isAwaited}
        onClick={onReload}
      >
        <RefreshCw size={13} aria-hidden="true" />
        Refresh
      </Button>
    </div>
  );
}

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
        <div className="min-h-0 flex-1 overflow-auto p-4" aria-busy={isLoading}>
          {children(value)}
        </div>
      </div>
    );
  }
  if (!isConnected) {
    return (
      <CentredMessage testId={`${testId}-disconnected`} title="Not connected">
        <ConnectButton connectionId={connectionId} />
      </CentredMessage>
    );
  }
  if (error && !isLoading) {
    return (
      <CentredMessage testId={`${testId}-error`} title={failure}>
        <p role="alert" className="text-error m-0 max-w-xl break-words">
          {error}
        </p>
        <Button variant="secondary" size="sm" onClick={reload}>
          Retry
        </Button>
      </CentredMessage>
    );
  }
  return (
    <div className="flex h-full items-center justify-center" data-testid={`${testId}-loading`}>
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

const SHORT_TEXT = 180;

/** Values from documents, drawn as text. A long command opens on request. */
export function CommandText({ text }: { readonly text: string }) {
  const [isOpen, setIsOpen] = useState(false);
  const isLong = text.length > SHORT_TEXT;
  return (
    <div className="flex flex-col items-start gap-1">
      <code
        data-testid="mongo-command-text"
        className="text-text-secondary font-mono text-xs wrap-anywhere whitespace-pre-wrap"
      >
        {isLong && !isOpen ? `${text.slice(0, SHORT_TEXT)}…` : text}
      </code>
      {isLong && (
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={isOpen}
          onClick={() => setIsOpen(previous => !previous)}
        >
          {isOpen ? 'Show less' : 'Show all'}
        </Button>
      )}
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
