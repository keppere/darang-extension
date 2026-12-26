export interface Lines {
  /** Runs `work` once everything that entered this line before has ended. Whoever is cancelled leaves at once. */
  enter<T>(line: string, signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T>;
}

/** Lines of work, by name: one at a time in each. */
export function createLines(): Lines {
  const last = new Map<string, Promise<unknown>>();
  return {
    enter<T>(line: string, signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
      const before = last.get(line) ?? Promise.resolve();
      const done = before.then(() => {
        signal?.throwIfAborted();
        return work();
      });
      const settled = done.then(
        () => undefined,
        () => undefined
      );
      last.set(line, settled);
      void settled.then(() => {
        if (last.get(line) === settled) last.delete(line);
      });
      if (!signal) return done;
      return new Promise((resolve, reject) => {
        const leave = (): void => reject(signal.reason as Error);
        if (signal.aborted) leave();
        signal.addEventListener('abort', leave, { once: true });
        done.then(resolve, reject).finally(() => signal.removeEventListener('abort', leave));
      });
    }
  };
}
