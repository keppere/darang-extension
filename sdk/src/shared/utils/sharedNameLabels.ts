/** Each entry with the label a list shows for it: its name, or what `tellApart` makes of it where several share the name. */
export function labelSharedNames<T extends { name: string }>(
  entries: readonly T[],
  tellApart: (entry: T) => string
): { label: string; entry: T }[] {
  const sharing = new Map<string, number>();
  for (const { name } of entries) sharing.set(name, (sharing.get(name) ?? 0) + 1);
  return entries.map(entry => ({
    label: sharing.get(entry.name) === 1 ? entry.name : tellApart(entry),
    entry
  }));
}
