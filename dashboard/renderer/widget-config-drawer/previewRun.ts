import { DEFAULT_TIMEOUT_MS } from '@ext/dashboard/renderer/execution/DashboardRunner';

/**
 * Keeps the drawer's preview query from outliving its use. A dashboard run is bounded (a timeout and
 * a cancel on the server); the drawer's preview used to be neither, so a heavy query kept running on
 * the database after the drawer was closed, or after the user ran another one.
 *
 * One preview is in flight at a time: starting a new one, closing the drawer, or the time limit all
 * cancel the previous one on the server.
 */
export interface PreviewRunTrackerOptions {
  /** Stops one run on the server (`queryApi.cancelWidget`). */
  cancel: (connectionId: string, runId: string) => Promise<boolean>;
  timeoutMs?: number;
}

export class PreviewRunTracker {
  private active: {
    cancel: () => Promise<boolean>;
    runId: string;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  constructor(private readonly options: PreviewRunTrackerOptions) {}

  /**
   * Registers a run that is about to start. Any run still in flight is cancelled first.
   * `cancel` is for a run that is not a query on a connection. `onTimeout` runs, after the cancel was sent, when the run is still going at the time limit.
   */
  start(
    connectionId: string,
    runId: string,
    onTimeout: (seconds: number) => void,
    cancel = () => this.options.cancel(connectionId, runId)
  ): void {
    this.cancelActive();
    const timeoutMs = this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const timer = setTimeout(() => {
      if (this.active?.runId !== runId) return;
      this.cancelActive();
      onTimeout(Math.round(timeoutMs / 1000));
    }, timeoutMs);
    this.active = { cancel, runId, timer };
  }

  /** The run ended by itself (a result or an error): nothing is left to cancel. */
  finish(runId: string): void {
    if (this.active?.runId !== runId) return;
    clearTimeout(this.active.timer);
    this.active = null;
  }

  /** True while `runId` is the run in flight: false once it was replaced, cancelled or timed out. */
  isCurrent(runId: string): boolean {
    return this.active?.runId === runId;
  }

  /** True while any run is in flight. */
  hasActive(): boolean {
    return this.active !== null;
  }

  /** Cancels the run in flight, if any. Safe to call on unmount. */
  cancelActive(): void {
    const active = this.active;
    if (!active) return;
    clearTimeout(active.timer);
    this.active = null;
    try {
      void active.cancel().catch(() => false);
    } catch {
      // A cancel that throws before it returns a promise must not break an unmount.
    }
  }
}
