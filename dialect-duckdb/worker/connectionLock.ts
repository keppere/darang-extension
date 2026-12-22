// ──────────────────────────────────────────────
// A FIFO lock for one DuckDB connection. A connection has room for one open streaming result: a second statement
// started while one is still being read fails with "Resource In Use Error: connection has an open result".
// Calls that overlap (two query tabs, a transaction command during a result, two catalog reads at once) therefore
// queue behind each other instead of failing.
// ──────────────────────────────────────────────

export class ConnectionLock {
  private tail: Promise<void> = Promise.resolve();

  /** Resolves with a `release` function once every earlier holder has released. Call it exactly once. */
  async acquire(): Promise<() => void> {
    let release!: () => void;
    const mine = new Promise<void>(resolve => {
      release = resolve;
    });
    const previous = this.tail;
    this.tail = previous.then(() => mine);
    await previous;
    return release;
  }
}
