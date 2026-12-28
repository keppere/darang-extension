import { PopupChoice } from './PopupChoice';
import { ScreenFooter } from './ScreenFooter';

const RATES = [
  { seconds: 0, label: 'Refresh by Hand' },
  { seconds: 2, label: 'Every 2 Seconds' },
  { seconds: 5, label: 'Every 5 Seconds' },
  { seconds: 10, label: 'Every 10 Seconds' },
  { seconds: 30, label: 'Every 30 Seconds' },
  { seconds: 60, label: 'Every Minute' }
];

export interface ReadingState {
  readonly readAtMs?: number;
  readonly isConnected: boolean;
  readonly isLoading: boolean;
}

/** The line under a screen that is read again and again: what there is, when it was read, and how often it is. */
export function ReadingFooter({
  testId,
  text,
  reading: { readAtMs, isConnected, isLoading },
  refreshSecs,
  shortestSecs = 0,
  onRefreshSecs,
  onReload
}: {
  readonly testId: string;
  readonly text?: string;
  readonly reading: ReadingState;
  readonly refreshSecs: number;
  /** What takes the server some work is not offered more often than this. */
  readonly shortestSecs?: number;
  readonly onRefreshSecs: (seconds: number) => void;
  readonly onReload: () => void;
}) {
  const rates = RATES.filter(({ seconds }) => seconds === 0 || seconds >= shortestSecs);
  return (
    <ScreenFooter
      text={text}
      // A read that nobody asked for just now does not show on the button.
      isRunning={isLoading && readAtMs !== undefined && refreshSecs === 0}
      refreshTestId={`${testId}-refresh`}
      canRefresh={isConnected}
      onRefresh={onReload}
    >
      {readAtMs !== undefined && (
        <span data-testid={`${testId}-read-at`} className="text-text-muted tabular-nums">
          Read at {new Date(readAtMs).toLocaleTimeString()}
        </span>
      )}
      <PopupChoice
        label="Automatic refresh"
        testId={`${testId}-interval`}
        value={String(refreshSecs)}
        options={rates.map(({ seconds, label }) => ({ value: String(seconds), label }))}
        onChange={seconds => onRefreshSecs(Number(seconds))}
      />
    </ScreenFooter>
  );
}
