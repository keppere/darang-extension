// ──────────────────────────────────────────────
// mongoTableRows.ts: what a list of the pack shows of its rows: the cells of its columns, the rows a filter leaves and
// their order.
// ──────────────────────────────────────────────

import type { FieldInfo } from '@shared/types/query.types';
import type { GridRow } from './gridModel';

export type Tone = 'success' | 'warning' | 'error' | 'muted' | 'neutral';

export interface MongoColumn<T> {
  readonly name: string;
  /** What the cell says; undefined leaves it empty. */
  readonly text: (row: T) => string | undefined;
  /** What the column is sorted by, where that is not its text. */
  readonly sortBy?: (row: T) => string | number | undefined;
  readonly isNumber?: boolean;
  /** In pixels, for what stands before the text. */
  readonly extraWidth?: number;
  /** Colours the text by what it says. */
  readonly tone?: (text: string) => Tone;
}

export interface RowSort {
  readonly column: string;
  readonly direction: 'ASC' | 'DESC';
}

/** A type only says how the grid draws a column here, and is not shown. */
export function columnField<T>({
  name,
  isNumber,
  tone
}: MongoColumn<T>): Omit<FieldInfo, 'orgName' | 'orgTable'> {
  return {
    name,
    type: isNumber ? 'int' : 'string',
    nullable: true,
    sparse: true,
    isEditable: true,
    ...(tone && { cellKind: 'status' as const })
  };
}

export function rowCells<T>(columns: readonly MongoColumn<T>[], row: T): GridRow {
  return Object.fromEntries(columns.map(({ name, text }) => [name, text(row)]));
}

/** The rows with a cell that contains every word of the filter. */
export function filterRows<T>(
  columns: readonly MongoColumn<T>[],
  rows: readonly T[],
  filter: string
): readonly T[] {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return rows;
  return rows.filter(row => {
    const texts = columns.map(({ text }) => text(row)?.toLowerCase() ?? '');
    return words.every(word => texts.some(text => text.includes(word)));
  });
}

/** Where each row goes, those without a value last. Undefined when they stay as they came. */
export function sortedOrder<T>(
  columns: readonly MongoColumn<T>[],
  rows: readonly T[],
  sort: RowSort | undefined
): number[] | undefined {
  const column = sort && columns.find(({ name }) => name === sort.column);
  if (!column) return undefined;
  const sign = sort.direction === 'ASC' ? 1 : -1;
  const values = rows.map(row => (column.sortBy ? column.sortBy(row) : column.text(row)));
  return rows
    .map((_row, at) => at)
    .sort((a, b) => {
      const [left, right] = [values[a], values[b]];
      if (left === undefined || right === undefined) {
        return Number(left === undefined) - Number(right === undefined) || a - b;
      }
      return sign * compare(left, right) || a - b;
    });
}

function compare(left: string | number, right: string | number): number {
  if (typeof left === 'number' && typeof right === 'number') return left - right;
  return String(left).localeCompare(String(right), 'en', { numeric: true, sensitivity: 'base' });
}
