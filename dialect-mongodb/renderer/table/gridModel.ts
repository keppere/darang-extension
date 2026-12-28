// ──────────────────────────────────────────────
// gridModel.ts: rows as the app's grid takes them. The grid finds a row by a key column that is not shown, and marks
// changes by it.
// ──────────────────────────────────────────────

import type { CellEdit, EditabilityContext, FieldInfo, RowDelete } from '@shared/types/query.types';

const MIN_WIDTH = 90;
const MAX_WIDTH = 320;
/** Longer texts all get the widest column. */
const MEASURED_LENGTH = 48;

/** The grid finds rows by table and key; every column here is of this one. */
const GRID_TABLE = 'rows';

export type GridRow = Record<string, unknown>;

/** Which cells of a row are not saved yet: these columns, or all of a deleted one. */
export type RowMark = 'deleted' | readonly string[];

export interface GridModel {
  /** The columns, and at the end the one that names the rows. */
  readonly fieldsWith: (shown: readonly FieldInfo[]) => FieldInfo[];
  readonly fields: FieldInfo[];
  readonly rows: GridRow[];
  readonly widths: Record<string, number>;
  readonly rowKey: (row: GridRow) => string;
  readonly context: EditabilityContext;
  readonly edits: CellEdit[];
  readonly deletes: RowDelete[];
}

interface GridModelParams {
  readonly fields: readonly Omit<FieldInfo, 'orgName' | 'orgTable'>[];
  readonly rows: readonly GridRow[];
  /** As many as there are rows. */
  readonly keys: readonly string[];
  readonly markOf: (index: number) => RowMark | undefined;
}

export function gridModel({ fields: columns, rows, keys, markOf }: GridModelParams): GridModel {
  const names = new Set(columns.map(({ name }) => name));
  let keyName = 'row';
  while (names.has(keyName)) keyName += '_';
  const keyField: FieldInfo = {
    name: keyName,
    type: '',
    nullable: false,
    orgName: keyName,
    orgTable: GRID_TABLE,
    hidden: true
  };
  const fields = columns.map(field => ({
    ...field,
    orgName: field.name,
    orgTable: GRID_TABLE
  }));
  const widths = columns.map(({ name, type }): [string, number] => [
    name,
    widthOf(name, type, rows)
  ]);

  const edits: CellEdit[] = [];
  const deletes: RowDelete[] = [];
  keys.forEach((key, index) => {
    const mark = markOf(index);
    if (!mark) return;
    const target = {
      rowKey: JSON.stringify({ [keyName]: key }),
      orgTable: GRID_TABLE,
      database: '',
      pkValues: {}
    };
    if (mark === 'deleted') {
      deletes.push(target);
      return;
    }
    for (const field of mark) {
      edits.push({
        ...target,
        field,
        orgName: field,
        originalValue: undefined,
        newValue: undefined
      });
    }
  });

  return {
    fieldsWith: shown => [...shown, keyField],
    fields,
    rows: rows.map((row, index) => ({ ...row, [keyName]: keys[index] })),
    widths: Object.fromEntries(widths),
    rowKey: row => String(row[keyName]),
    context: {
      canEdit: true,
      canInsert: false,
      isJoinQuery: false,
      tables: { [GRID_TABLE]: { database: '', pkColumns: [keyName], pkInResult: true } }
    },
    edits,
    deletes
  };
}

function widthOf(name: string, type: string, rows: readonly GridRow[]): number {
  let longest = Math.max(name.length, type.length) + 4;
  for (const row of rows) {
    longest = Math.max(longest, Math.min(MEASURED_LENGTH, String(row[name] ?? '').length));
  }
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, longest * 8 + 28));
}
