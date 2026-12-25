/** A value of a database as text, or `undefined` for bytes. */
export function databaseText(value: unknown): string | undefined {
  if (value instanceof Date) return value.toISOString();
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return undefined;
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/** The first name that is there more than once. */
export const twiceIn = (names: readonly string[]): string | undefined =>
  names.find((name, index) => names.indexOf(name) !== index);
