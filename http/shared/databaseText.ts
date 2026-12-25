/** A value of a database as text, or `undefined` for one that is none, such as bytes. */
export function databaseText(value: unknown): string | undefined {
  // A zero date of MySQL is an invalid one here.
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return undefined;
  return typeof value === 'object'
    ? JSON.stringify(value, (_, part: unknown) => (typeof part === 'bigint' ? String(part) : part))
    : String(value);
}

/** The first name that is there more than once. */
export const twiceIn = (names: readonly string[]): string | undefined =>
  names.find((name, index) => names.indexOf(name) !== index);
