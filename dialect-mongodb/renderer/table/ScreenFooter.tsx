import type { ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from '@host/renderer/ui';

interface ScreenFooterProps {
  readonly text: ReactNode;
  readonly isRunning?: boolean;
  readonly elapsedMs?: number;
  readonly refreshTestId: string;
  readonly canRefresh?: boolean;
  /** Absent where there is nothing to read again. */
  readonly onRefresh?: () => void;
  /** At the right end. */
  readonly children?: ReactNode;
}

/** The line under a screen: how much there is, how long it took, and how it is shown. */
export function ScreenFooter({
  text,
  isRunning = false,
  elapsedMs,
  refreshTestId,
  canRefresh = true,
  onRefresh,
  children
}: ScreenFooterProps) {
  return (
    <div
      data-testid="mongo-screen-footer"
      className="border-border bg-bg-panel text-text-secondary flex h-7 shrink-0 items-center gap-2 overflow-hidden border-t px-3 text-xs"
    >
      {onRefresh && (
        <Button
          variant="icon"
          size="sm"
          title="Refresh"
          aria-label="Refresh"
          data-testid={refreshTestId}
          disabled={!canRefresh || isRunning}
          onClick={onRefresh}
        >
          <RefreshCw size={12} className={isRunning ? 'animate-spin' : ''} aria-hidden="true" />
        </Button>
      )}
      <span
        data-testid="mongo-screen-footer-text"
        className="min-w-0 truncate tabular-nums"
        title={typeof text === 'string' ? text : undefined}
      >
        {text}
      </span>
      {elapsedMs !== undefined && !isRunning && (
        <span className="text-text-muted shrink-0 tabular-nums">{elapsedText(elapsedMs)}</span>
      )}
      <div className="ml-auto flex shrink-0 items-center gap-1">{children}</div>
    </div>
  );
}

function elapsedText(ms: number): string {
  return ms < 1_000 ? `${Math.round(ms)} ms` : `${(ms / 1_000).toFixed(1)} s`;
}
