/** Lets a limited number of requests run, in total and per origin. The rest wait in order. */
export class RequestQueue {
  private running = 0;
  private readonly perOrigin = new Map<string, number>();
  private readonly waiting: { origin: string; start: () => void }[] = [];

  constructor(
    private readonly maxRunning = 20,
    private readonly maxPerOrigin = 6
  ) {}

  /** Resolves with the function that gives the place back. Rejects with the signal's reason when it aborts first. */
  enter(origin: string, signal: AbortSignal): Promise<() => void> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason as Error);
      const onAbort = (): void => {
        const index = this.waiting.indexOf(entry);
        if (index !== -1) this.waiting.splice(index, 1);
        reject(signal.reason as Error);
      };
      const entry = {
        origin,
        start: () => {
          signal.removeEventListener('abort', onAbort);
          let isHeld = true;
          resolve(() => {
            if (!isHeld) return;
            isHeld = false;
            this.leave(origin);
          });
        }
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.waiting.push(entry);
      this.startNext();
    });
  }

  private leave(origin: string): void {
    this.running -= 1;
    const count = (this.perOrigin.get(origin) ?? 1) - 1;
    if (count > 0) this.perOrigin.set(origin, count);
    else this.perOrigin.delete(origin);
    this.startNext();
  }

  private startNext(): void {
    for (let index = 0; index < this.waiting.length && this.running < this.maxRunning;) {
      const { origin, start } = this.waiting[index];
      const count = this.perOrigin.get(origin) ?? 0;
      if (count >= this.maxPerOrigin) {
        index += 1;
        continue;
      }
      this.waiting.splice(index, 1);
      this.running += 1;
      this.perOrigin.set(origin, count + 1);
      start();
    }
  }
}
