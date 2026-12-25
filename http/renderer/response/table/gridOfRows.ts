import type { FieldInfo } from '@shared/types/query.types';
import type { ReplyRows, TableCell } from '@ext/http/shared/replyTable';
import { kindsIn, shownValue } from '@ext/http/shared/tableValues';

export type GridRow = Record<string, unknown>;

/** The rows as the host's grid and export take them. */
export function gridOfRows(
  { columns, rows }: ReplyRows,
  toValue: (cell: TableCell) => unknown = shownValue
): { fields: FieldInfo[]; rows: GridRow[] } {
  const fields = columns.map((name, index): FieldInfo => {
    const kinds = [...kindsIn(rows, index)];
    return {
      name,
      type: kinds.join(' | '),
      nullable: true,
      isMixed: kinds.length > 1,
      // An item that lacks the key is not one that says null.
      sparse: true
    };
  });
  const gridRows = rows.map(row => {
    // Without a prototype: a reply can have a key such as `constructor` in some rows only.
    const gridRow: GridRow = Object.create(null);
    row.forEach((cell, index) => {
      if (cell !== undefined) gridRow[columns[index]] = toValue(cell);
    });
    return gridRow;
  });
  return { fields, rows: gridRows };
}
