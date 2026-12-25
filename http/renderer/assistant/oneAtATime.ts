let last: Promise<unknown> = Promise.resolve();

/**
 * Waits for the assistant's action before it. Two at once would ask two questions, and the second would change what is
 * on screen behind the first.
 */
export function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  const next = last.then(work);
  last = next.catch(() => undefined);
  return next;
}
