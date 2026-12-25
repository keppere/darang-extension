export type RunOutcome<T> =
  | { status: 'ok'; value: T }
  | { status: 'error'; error: Error }
  | { status: 'timeout' }
  | { status: 'superseded' };

export interface DashboardRunnerOptions {
  maxConcurrent?: number; // default 4
  timeoutMs?: number; // default 120_000
}

interface QueuedRunItem {
  id: number;
  widgetId: string;
  task: (signal: AbortSignal) => Promise<unknown>;
  resolve: (outcome: RunOutcome<unknown>) => void;
}

interface ExecutingRunItem {
  id: number;
  widgetId: string;
  abortController: AbortController;
  timeoutTimer: ReturnType<typeof setTimeout> | null;
  slotReleased: boolean;
  settled: boolean;
  resolve: (outcome: RunOutcome<unknown>) => void;
}

export const DEFAULT_TIMEOUT_MS = 120_000;

export class DashboardRunner {
  private readonly maxConcurrent: number;
  readonly timeoutMs: number;
  private activeSlots = 0;
  private nextId = 1;
  private disposed = false;
  private queue: QueuedRunItem[] = [];
  private readonly executing = new Map<number, ExecutingRunItem>();

  constructor(options?: DashboardRunnerOptions) {
    this.maxConcurrent =
      options?.maxConcurrent !== undefined && options.maxConcurrent > 0 ? options.maxConcurrent : 4;
    this.timeoutMs =
      options?.timeoutMs !== undefined && options.timeoutMs > 0 ? options.timeoutMs : 120_000;
  }

  /** Start or queue a run. The task gets an AbortSignal that is aborted on timeout, supersede and dispose. */
  run<T>(widgetId: string, task: (signal: AbortSignal) => Promise<T>): Promise<RunOutcome<T>> {
    if (this.disposed) {
      return Promise.resolve({ status: 'superseded' });
    }

    // 1. Check if widget is already queued. If so, supersede old queued item and preserve queue position.
    const queuedIndex = this.queue.findIndex(item => item.widgetId === widgetId);
    if (queuedIndex !== -1) {
      const oldItem = this.queue[queuedIndex];
      oldItem.resolve({ status: 'superseded' });

      return new Promise<RunOutcome<T>>(resolve => {
        const newItem: QueuedRunItem = {
          id: this.nextId++,
          widgetId,
          task: signal => task(signal),
          resolve: outcome => {
            resolve(outcome as RunOutcome<T>);
          }
        };
        this.queue[queuedIndex] = newItem;
      });
    }

    // 2. Check if widget is currently executing. If so, supersede executing item, release slot at once.
    const executing = Array.from(this.executing.values()).find(
      e => e.widgetId === widgetId && !e.settled
    );
    if (executing) {
      this.supersede(executing);
    }

    // 3. Queue the new run and pump queue.
    return new Promise<RunOutcome<T>>(resolve => {
      const newItem: QueuedRunItem = {
        id: this.nextId++,
        widgetId,
        task: signal => task(signal),
        resolve: outcome => {
          resolve(outcome as RunOutcome<T>);
        }
      };
      this.queue.push(newItem);
      this.pumpQueue();
    });
  }

  /**
   * Like `run`, but resolves `{status:'skipped'}`-style no-op when the widget already has a run queued
   * or executing. Used by refresh timers so they never pile up.
   */
  runIfIdle<T>(
    widgetId: string,
    task: (signal: AbortSignal) => Promise<T>
  ): Promise<RunOutcome<T> | { status: 'skipped' }> {
    if (this.disposed) {
      return Promise.resolve({ status: 'superseded' });
    }
    if (this.isBusy(widgetId)) {
      return Promise.resolve({ status: 'skipped' });
    }
    return this.run(widgetId, task);
  }

  /** Ends what a widget runs or waits for, because its rows are not wanted any more. True when there was something. */
  cancel(widgetId: string): boolean {
    const isQueued = (item: QueuedRunItem): boolean => item.widgetId === widgetId;
    const queued = this.queue.filter(isQueued);
    this.queue = this.queue.filter(item => !isQueued(item));
    for (const item of queued) item.resolve({ status: 'superseded' });

    const running = [...this.executing.values()].filter(e => e.widgetId === widgetId && !e.settled);
    for (const executing of running) this.supersede(executing);
    if (running.length > 0) this.pumpQueue();
    return queued.length + running.length > 0;
  }

  isBusy(widgetId: string): boolean {
    if (this.disposed) return false;
    const inQueue = this.queue.some(item => item.widgetId === widgetId);
    if (inQueue) return true;
    for (const e of this.executing.values()) {
      if (e.widgetId === widgetId && !e.settled) return true;
    }
    return false;
  }

  pendingCount(): number {
    if (this.disposed) return 0;
    let activeExecuting = 0;
    for (const e of this.executing.values()) {
      if (!e.settled) activeExecuting++;
    }
    return this.queue.length + activeExecuting;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    // Clear and resolve queued runs
    const queued = this.queue;
    this.queue = [];
    for (const item of queued) {
      item.resolve({ status: 'superseded' });
    }

    // Abort and resolve executing runs
    const executingList = Array.from(this.executing.values());
    this.executing.clear();
    this.activeSlots = 0;

    for (const executing of executingList) {
      if (executing.timeoutTimer) {
        clearTimeout(executing.timeoutTimer);
        executing.timeoutTimer = null;
      }
      if (!executing.settled) {
        executing.settled = true;
        executing.abortController.abort();
        executing.resolve({ status: 'superseded' });
      }
    }
  }

  /** Leaves the free slot to the caller, who may have a run for it. */
  private supersede(executing: ExecutingRunItem): void {
    executing.settled = true;
    if (executing.timeoutTimer) {
      clearTimeout(executing.timeoutTimer);
      executing.timeoutTimer = null;
    }
    executing.abortController.abort();
    executing.resolve({ status: 'superseded' });
    this.executing.delete(executing.id);
    if (!executing.slotReleased) {
      executing.slotReleased = true;
      this.activeSlots--;
    }
  }

  private pumpQueue(): void {
    if (this.disposed) return;
    while (this.activeSlots < this.maxConcurrent && this.queue.length > 0) {
      const item = this.queue.shift()!;
      this.executeItem(item);
    }
  }

  private executeItem(item: QueuedRunItem): void {
    this.activeSlots++;
    const controller = new AbortController();
    const executing: ExecutingRunItem = {
      id: this.nextId++,
      widgetId: item.widgetId,
      abortController: controller,
      timeoutTimer: null,
      slotReleased: false,
      settled: false,
      resolve: item.resolve
    };
    this.executing.set(executing.id, executing);

    if (this.timeoutMs > 0 && Number.isFinite(this.timeoutMs)) {
      executing.timeoutTimer = setTimeout(() => {
        if (executing.settled) return;
        executing.settled = true;
        executing.timeoutTimer = null;
        controller.abort();
        // Forget it now: a task that never settles must not stay in the map forever.
        this.executing.delete(executing.id);
        this.releaseSlot(executing);
        executing.resolve({ status: 'timeout' });
      }, this.timeoutMs);
    }

    (async () => {
      try {
        const value = await item.task(controller.signal);
        if (executing.settled) return;
        executing.settled = true;
        if (executing.timeoutTimer) {
          clearTimeout(executing.timeoutTimer);
          executing.timeoutTimer = null;
        }
        this.releaseSlot(executing);
        executing.resolve({ status: 'ok', value });
      } catch (err: unknown) {
        if (executing.settled) return;
        executing.settled = true;
        if (executing.timeoutTimer) {
          clearTimeout(executing.timeoutTimer);
          executing.timeoutTimer = null;
        }
        this.releaseSlot(executing);
        const error = err instanceof Error ? err : new Error(String(err));
        executing.resolve({ status: 'error', error });
      } finally {
        if (executing.settled) {
          this.executing.delete(executing.id);
        }
      }
    })();
  }

  private releaseSlot(executing: ExecutingRunItem): void {
    if (!executing.slotReleased) {
      executing.slotReleased = true;
      this.activeSlots--;
      this.pumpQueue();
    }
  }
}
