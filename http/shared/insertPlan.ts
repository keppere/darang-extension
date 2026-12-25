import { isMasked, valueOf } from './tableValues';
import type { ReplyRows, TableCell } from './replyTable';

/** A column of the table that gets the rows. */
export interface TargetColumn {
  name: string;
  type: string;
  nullable: boolean;
  defaultValue?: string;
  isPrimaryKey: boolean;
}

/** For each column of the reply, the table's column it goes to. `undefined`: not inserted. */
export type ColumnMapping = readonly (string | undefined)[];

/** What to do with a value that holds a masked secret. */
export type MaskedChoice = 'leave-out-rows' | 'null' | 'as-shown';

const SAMENESS: readonly ((name: string) => string)[] = [
  name => name,
  name => name.toLowerCase(),
  name => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
];

/** Matches by name: the same one first, then without regard to case, then `userId` with `user_id`. */
export function matchColumns(
  names: readonly string[],
  targets: readonly Pick<TargetColumn, 'name'>[]
): ColumnMapping {
  const mapping: (string | undefined)[] = names.map(() => undefined);
  const free = new Set(targets.map(({ name }) => name));
  for (const normalize of SAMENESS) {
    names.forEach((name, index) => {
      const key = normalize(name);
      if (mapping[index] !== undefined || key === '') return;
      const match = [...free].find(target => normalize(target) === key);
      if (match === undefined) return;
      mapping[index] = match;
      free.delete(match);
    });
  }
  return mapping;
}

/** Another column of the reply that went to `target` is not inserted any more. */
export function withTarget(
  mapping: ColumnMapping,
  index: number,
  target: string | undefined
): ColumnMapping {
  return mapping.map((current, at) => {
    if (at === index) return target;
    return current === target ? undefined : current;
  });
}

/** Columns that refuse an empty value and get none. A key may still fill itself in. */
export function columnsLeftEmpty(
  mapping: ColumnMapping,
  targets: readonly TargetColumn[]
): string[] {
  return targets
    .filter(
      ({ name, nullable, defaultValue, isPrimaryKey }) =>
        !nullable && defaultValue === undefined && !isPrimaryKey && !mapping.includes(name)
    )
    .map(({ name }) => name);
}

/** How many rows would store a masked secret. */
export function countMaskedRows(rows: ReplyRows['rows'], mapping: ColumnMapping): number {
  return rows.filter(row => row.some((cell, at) => mapping[at] !== undefined && isMasked(cell)))
    .length;
}

const HOLDS_TEXT = /char|text|clob|string/i;

function storedValue(cell: TableCell, type: string): string | boolean | null {
  const read = valueOf(cell);
  if (read.kind === 'null') return null;
  // As text it would be stored as the words `true` and `false`, which only a text column should hold.
  if (read.kind === 'boolean') return HOLDS_TEXT.test(type) ? String(read.value) : read.value;
  return read.value;
}

export interface RowsToInsert {
  columns: string[];
  rows: (string | boolean | null)[][];
}

/** The rows for the table's own columns. A number stays text: as a JavaScript number it could lose digits. */
export function rowsToInsert(
  rows: ReplyRows['rows'],
  mapping: ColumnMapping,
  targets: readonly TargetColumn[],
  masked: MaskedChoice
): RowsToInsert {
  const used = mapping.flatMap((name, index) => {
    const target = targets.find(column => column.name === name);
    return target ? [{ index, target }] : [];
  });
  const kept =
    masked === 'leave-out-rows'
      ? rows.filter(row => !used.some(({ index }) => isMasked(row[index])))
      : rows;
  return {
    columns: used.map(({ target }) => target.name),
    rows: kept.map(row =>
      used.map(({ index, target }) =>
        masked === 'null' && isMasked(row[index]) ? null : storedValue(row[index], target.type)
      )
    )
  };
}
