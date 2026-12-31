import type { FieldInfo } from '@shared/types/query.types';

/** Some drivers send a decimal as text. */
const isText = (value: unknown) =>
  typeof value === 'string' && (value.trim() === '' || Number.isNaN(Number(value)));

/**
 * The columns a chart is chosen from. Left out are a name that is the same in every row, when another column tells the
 * rows apart, and the raw `key` of a bucket that has its text in `key_as_string`.
 */
export function chartableFields<F extends Pick<FieldInfo, 'name'>>(
  fields: readonly F[],
  rows: readonly Record<string, unknown>[]
): readonly F[] {
  if (rows.length < 2) return fields;
  const isLabel = (name: string) => rows.every(row => isText(row[name]));
  const count = (name: string) => new Set(rows.map(row => row[name])).size;

  const hasReadableKey = isLabel('key_as_string') && count('key_as_string') === count('key');
  const readable = hasReadableKey ? fields.filter(({ name }) => name !== 'key') : fields;
  const labels = readable.filter(({ name }) => isLabel(name));
  if (!labels.some(({ name }) => count(name) > 1)) return readable;
  return readable.filter(field => !labels.includes(field) || count(field.name) > 1);
}
