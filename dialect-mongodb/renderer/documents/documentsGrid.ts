// ──────────────────────────────────────────────
// documentsGrid.ts: the documents as the app's grid takes them. A row's id is a column that is not shown: the grid marks
// changes by it.
// ──────────────────────────────────────────────

import { formatBytesKB } from '@host/renderer/platform';
import {
  documentTable,
  knownFields,
  type DocumentColumn
} from '@ext/dialect-mongodb/shared/documentPage';
import { valueAt } from '@ext/dialect-mongodb/shared/editPlan';
import { isChangedAt, type DocumentRow } from '@ext/dialect-mongodb/shared/stagedRows';
import { compareMongoValues } from '@ext/dialect-mongodb/shared/valueOrder';
import type { CellEdit, EditabilityContext, FieldInfo, RowDelete } from '@shared/types/query.types';
import type { LocalSort } from './documentsState';
import { rowKey } from './useDocumentEditing';

const MIN_WIDTH = 100;
const MAX_WIDTH = 320;

/** The grid reads a type's name for how to draw a cell: `TIMESTAMP` is a SQL date there. */
const GRID_TYPES: Readonly<Record<string, string>> = { timestamp: 'BSON time' };

/** The grid finds rows by table and key; every field here is of this one. */
const GRID_TABLE = 'documents';

export interface DocumentsGrid {
  readonly columns: ReadonlyMap<string, DocumentColumn>;
  readonly fields: FieldInfo[];
  /** The column that names the rows; it is never shown. */
  readonly keyField: FieldInfo;
  readonly rows: Record<string, unknown>[];
  readonly widths: Record<string, number>;
  readonly rowKey: (row: Record<string, unknown>) => string;
  readonly context: EditabilityContext;
  readonly edits: CellEdit[];
  readonly deletes: RowDelete[];
}

export function documentsGrid(
  rows: readonly DocumentRow[],
  expanded: readonly string[]
): DocumentsGrid {
  const table = documentTable(
    rows.map(row => row.document),
    new Set(expanded)
  );
  const names = new Set(table.columns.map(({ name }) => name));
  let keyName = 'row';
  while (names.has(keyName)) keyName += '_';
  const fields = table.columns.map(({ name, type }): FieldInfo => ({
    name,
    type: GRID_TYPES[type] ?? type,
    nullable: true,
    isPrimaryKey: name === '_id',
    orgName: name,
    orgTable: GRID_TABLE,
    // Of a view too: only then does the grid ask for the text, and can the tab say why it is not to be changed.
    isEditable: true
  }));
  const keyField: FieldInfo = {
    name: keyName,
    type: '',
    nullable: false,
    orgName: keyName,
    orgTable: GRID_TABLE,
    hidden: true
  };
  const widths = table.columns.map(({ name, type }): [string, number] => {
    const lengths = table.rows.map(row => String(row[name] ?? '').length);
    const longest = lengths.reduce(
      (most, length) => Math.max(most, length),
      Math.max(name.length, type.length) + 4
    );
    return [name, Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, longest * 8 + 28))];
  });
  table.rows.forEach((row, at) => {
    row[keyName] = rowKey(rows[at]);
    const note = unloadedNote(rows[at]);
    const free = note && table.columns.find(({ name }) => row[name] === '');
    if (free) row[free.name] = note;
  });
  return {
    columns: new Map(table.columns.map(column => [column.name, column])),
    fields,
    keyField,
    rows: table.rows,
    widths: Object.fromEntries(widths),
    rowKey: row => String(row[keyName]),
    context: {
      canEdit: true,
      canInsert: false,
      isJoinQuery: false,
      tables: { [GRID_TABLE]: { database: '', pkColumns: [keyName], pkInResult: true } }
    },
    ...changesOf(rows, table.columns, keyName)
  };
}

/** Why a document shows only its key. */
export function unloadedNote({ document }: DocumentRow): string | undefined {
  if (document.kind === 'document') return undefined;
  if (document.kind === 'gone') return 'This document no longer exists.';
  if (document.error !== undefined) return `Not loaded: ${document.error}`;
  return `${formatBytesKB(document.byteLength)}, too large to load with the others`;
}

function changesOf(
  rows: readonly DocumentRow[],
  columns: readonly DocumentColumn[],
  keyName: string
): Pick<DocumentsGrid, 'edits' | 'deletes'> {
  const deleteOf = (row: DocumentRow): RowDelete => ({
    rowKey: JSON.stringify({ [keyName]: rowKey(row) }),
    orgTable: GRID_TABLE,
    database: '',
    pkValues: {}
  });
  const edits = rows.flatMap((row): CellEdit[] => {
    // All of a new document is new: its row says so.
    if (!row.staged || row.mark === 'new') return [];
    return columns
      .filter(({ path }) => isChangedAt(row, path))
      .map(({ name }) => ({
        ...deleteOf(row),
        field: name,
        orgName: name,
        originalValue: undefined,
        newValue: undefined
      }));
  });
  return { edits, deletes: rows.filter(row => row.mark === 'deleted').map(deleteOf) };
}

/** The places of the rows in the order of `sort`, new documents first. Undefined when they stay as they came. */
export function sortedPlaces(
  rows: readonly DocumentRow[],
  sort: LocalSort | undefined
): number[] | undefined {
  if (!sort) return undefined;
  const sign = sort.direction === 'ASC' ? 1 : -1;
  const values = rows.map(({ document }) => valueAt(knownFields(document), sort.path));
  return rows
    .map((_row, at) => at)
    .sort((a, b) => {
      const byNew = Number(rows[b].mark === 'new') - Number(rows[a].mark === 'new');
      return byNew || sign * compareMongoValues(values[a], values[b]) || a - b;
    });
}
