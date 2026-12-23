/** Returns a shallow copy without `undefined`, `null`, or empty-string values, or `undefined` if nothing remains. */
export function cleanObject<T extends object>(obj: T | undefined): T | undefined {
  if (!obj) return undefined;
  const entries = Object.entries(obj).filter(([, v]) => v !== undefined && v !== '' && v !== null);
  return entries.length ? (Object.fromEntries(entries) as T) : undefined;
}
