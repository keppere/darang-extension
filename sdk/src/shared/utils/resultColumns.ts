/**
 * Names for the columns of a result, each one once: a second `id` becomes `id (2)`, and a column without a name `(No column name)`.
 * Rows travel as objects, so two columns with one name would leave a single value.
 */
export function dedupeColumnNames(names: string[]): string[] {
  const counts = new Map<string, number>();
  const result: string[] = [];
  const assigned = new Set<string>();

  for (const rawName of names) {
    const baseName = rawName === '' ? '(No column name)' : rawName;
    let candidate = baseName;
    let index = (counts.get(baseName) ?? 0) + 1;
    counts.set(baseName, index);

    if (index > 1) {
      candidate = `${baseName} (${index})`;
    }
    while (assigned.has(candidate)) {
      index++;
      candidate = `${baseName} (${index})`;
    }
    counts.set(baseName, index);
    assigned.add(candidate);
    result.push(candidate);
  }

  return result;
}

/** A row the driver gave as an array, as an object under the names of `dedupeColumnNames`. */
export function rowFromValues(
  names: readonly string[],
  values: readonly unknown[]
): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  for (let i = 0; i < names.length; i++) {
    if (names[i] === '__proto__') {
      // Assigning it would set the prototype and lose the value.
      Object.defineProperty(row, names[i], { value: values[i], enumerable: true, writable: true });
    } else {
      row[names[i]] = values[i];
    }
  }
  return row;
}
