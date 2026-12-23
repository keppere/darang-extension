/**
 * A small, local FIFO async mutex for SQLite in-memory databases.
 *
 * Why this is needed:
 * Unlike file-backed SQLite databases which can open a secondary read-only connection
 * handle (`new Database(path, { readonly: true })`), an in-memory (`:memory:`) database
 * exists entirely within a single connection handle. It cannot be opened by a second handle.
 *
 * Therefore, read-only queries on `:memory:` must run on the main handle under
 * `PRAGMA query_only = ON` for the duration of the statement batch and restore it in
 * `finally`. However, Darang's query streaming loop yields to the Node event loop
 * (`await tick()`) between row batches to keep the worker responsive. Without
 * serialization, a concurrent query from another tab could interleave during those
 * yields and either fail because `query_only` is still ON, or execute writes.
 *
 * This mutex serializes query execution on `:memory:` databases so that no other query
 * interleaves while `PRAGMA query_only = ON` is active across event loop yields.
 */
export class AsyncMutex {
  private queue: Array<() => void> = [];
  private locked = false;

  async acquire(): Promise<() => void> {
    if (this.locked) {
      await new Promise<void>(resolve => this.queue.push(resolve));
    }
    this.locked = true;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.queue.shift();
      if (next) {
        next();
      } else {
        this.locked = false;
      }
    };
  }
}
