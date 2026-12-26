import { isRecord } from '@shared/utils/guards';
import type { HttpField } from './collection.types';

type JsonRecord = Record<string, unknown>;

export function readText(value: unknown): string {
  if (typeof value === 'string') return value;
  return value === undefined || value === null ? '' : JSON.stringify(value);
}

export const readOptionalText = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

export const readRecords = (value: unknown): JsonRecord[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];

/**
 * An id for every record: its own, or a new one where it has none or an earlier record has the same. New ids depend only
 * on the document, so two devices that repair the same document agree on them.
 */
export function assignIds(records: readonly JsonRecord[], prefix: string): string[] {
  const own = records.map(record => (typeof record.id === 'string' ? record.id : ''));
  const reserved = new Set(own);
  const used = new Set<string>();
  const nextSuffix = new Map<string, number>();
  return own.map(id => {
    if (id !== '' && !used.has(id)) {
      used.add(id);
      return id;
    }
    const base = id === '' ? prefix : id;
    let suffix = nextSuffix.get(base) ?? 2;
    while (reserved.has(`${base}~${suffix}`) || used.has(`${base}~${suffix}`)) suffix++;
    nextSuffix.set(base, suffix + 1);
    const fresh = `${base}~${suffix}`;
    used.add(fresh);
    return fresh;
  });
}

export function readFields(value: unknown): HttpField[] {
  const records = readRecords(value);
  const ids = assignIds(records, 'field');
  return records.map((record, index) => ({
    ...record,
    id: ids[index],
    name: readText(record.name),
    value: readText(record.value),
    enabled: record.enabled === false ? false : undefined,
    description: readOptionalText(record.description)
  }));
}
