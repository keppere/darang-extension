export type StatusRange = readonly [from: number, to: number];

/** `200`, `2xx` or `200-299`. */
export function readStatusRange(text: string): StatusRange | undefined {
  const trimmed = text.trim();
  const family = /^([1-9])xx$/i.exec(trimmed)?.[1];
  if (family) return [Number(family) * 100, Number(family) * 100 + 99];
  const match = /^(\d{3})(?:\s*-\s*(\d{3}))?$/.exec(trimmed);
  if (!match) return undefined;
  const from = Number(match[1]);
  const to = Number(match[2] ?? match[1]);
  return from <= to ? [from, to] : undefined;
}

/** The ranges of a list such as `200, 201, 3xx`, or `undefined` when one of them cannot be read. */
export function readStatusList(text: string): StatusRange[] | undefined {
  const entries = text.split(',').filter(entry => entry.trim() !== '');
  const ranges = entries.flatMap(entry => {
    const range = readStatusRange(entry);
    return range ? [range] : [];
  });
  return entries.length > 0 && ranges.length === entries.length ? ranges : undefined;
}

export const isInRange = (status: number, [from, to]: StatusRange): boolean =>
  status >= from && status <= to;
