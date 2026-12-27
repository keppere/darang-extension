// ──────────────────────────────────────────────
// documentsGrid.ts: the documents as the app's grid takes them, and their order.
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
import { gridModel, type GridModel, type RowMark } from '../table/gridModel';
import type { LocalSort } from './documentsState';
import { rowKey } from './useDocumentEditing';

/** The grid reads a type's name for how to draw a cell: `TIMESTAMP` is a SQL date there. */
const GRID_TYPES: Readonly<Record<string, string>> = { timestamp: 'BSON time' };

export interface DocumentsGrid extends GridModel {
  readonly columns: ReadonlyMap<string, DocumentColumn>;
}

export function documentsGrid(
  rows: readonly DocumentRow[],
  expanded: readonly string[]
): DocumentsGrid {
  const { columns, rows: cells } = documentTable(
    rows.map(row => row.document),
    new Set(expanded)
  );
  cells.forEach((row, at) => {
    const note = unloadedNote(rows[at]);
    const free = note && columns.find(({ name }) => row[name] === '');
    if (free) row[free.name] = note;
  });
  const model = gridModel({
    fields: columns.map(({ name, type }) => ({
      name,
      type: GRID_TYPES[type] ?? type,
      nullable: true,
      isPrimaryKey: name === '_id',
      // Of a view too: only then does the grid ask for the text, and can the tab say why it is not to be changed.
      isEditable: true
    })),
    rows: cells,
    keys: rows.map(rowKey),
    markOf: at => markOf(rows[at], columns)
  });
  return { ...model, columns: new Map(columns.map(column => [column.name, column])) };
}

function markOf(row: DocumentRow, columns: readonly DocumentColumn[]): RowMark | undefined {
  if (row.mark === 'deleted') return 'deleted';
  // All of a new document is new: its row says so.
  if (!row.staged || row.mark === 'new') return undefined;
  return columns.filter(({ path }) => isChangedAt(row, path)).map(({ name }) => name);
}

/** Why a document shows only its key. */
export function unloadedNote({ document }: DocumentRow): string | undefined {
  if (document.kind === 'document') return undefined;
  if (document.kind === 'gone') return 'This document no longer exists.';
  if (document.error !== undefined) return `Not loaded: ${document.error}`;
  return `${formatBytesKB(document.byteLength)}, too large to load with the others`;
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
