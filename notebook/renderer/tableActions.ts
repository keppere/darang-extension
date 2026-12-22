import { createElement } from 'react';
import type { Editor, Range } from '@tiptap/core';
import type { Node as ProseMirrorNode, NodeType } from '@tiptap/pm/model';
import { closeHistory } from '@tiptap/pm/history';
import { Selection, TextSelection, type Transaction } from '@tiptap/pm/state';
import {
  CellSelection,
  TableMap,
  addColumn,
  addRow,
  removeColumn,
  removeRow,
  tableNodeTypes
} from '@tiptap/pm/tables';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, PanelTop, Trash2 } from 'lucide-react';
import type { SlashCommandItem } from '@ext/notebook/renderer/SlashMenu';

export type TableActionKind =
  | 'addRowAbove'
  | 'addRowBelow'
  | 'addColumnLeft'
  | 'addColumnRight'
  | 'toggleHeaderRow'
  | 'deleteRow'
  | 'deleteColumn'
  | 'deleteTable';

export interface TableTarget {
  tablePos: number;
  tableNode: ProseMirrorNode;
  cellPos: number;
  cellNode: ProseMirrorNode;
  rowIndex: number;
  colIndex: number;
  rowCount: number;
  colCount: number;
  isHeaderRow: boolean;
}

export type TableSelectionScope = 'ifInside' | 'always' | 'never';

export interface ExecuteTableActionOptions {
  /** Position inside (or at the start of) the target cell. Defaults to current selection. */
  cellPos?: number;
  /** Optional range (e.g. `/row` slash query) to delete in the same undoable transaction. */
  deleteRange?: Range;
  /**
   * How to combine an active `CellSelection` with `cellPos`:
   * - `'ifInside'` (default when `cellPos` is set): use the `CellSelection` when `cellPos` is inside it,
   *   otherwise act on `cellPos` only (hover handles).
   * - `'always'`: always use an active `CellSelection` in the same table (`Table options` menu).
   * - `'never'`: always act on the single `cellPos` only (edge `+` insert bars).
   */
  selectionScope?: TableSelectionScope;
}

interface CellRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

function isRowHeaderEnabled(tableNode: ProseMirrorNode, map: TableMap): boolean {
  if (map.height === 0 || map.width === 0) return false;
  for (let col = 0; col < map.width; col += 1) {
    const cell = tableNode.nodeAt(map.map[col]);
    if (!cell || cell.type.spec.tableRole !== 'header_cell') {
      return false;
    }
  }
  return true;
}

/** A real header column requires >= 2 rows so a 1-row header table is never misread as a header column. */
function isRealHeaderColumn(tableNode: ProseMirrorNode, map: TableMap, col: number): boolean {
  if (map.height < 2 || col < 0 || col >= map.width) return false;
  for (let row = 0; row < map.height; row += 1) {
    const cell = tableNode.nodeAt(map.map[row * map.width + col]);
    if (!cell || cell.type.spec.tableRole !== 'header_cell') {
      return false;
    }
  }
  return true;
}

/** Resolve a document position to its enclosing table and cell coordinates. */
export function resolveTableTarget(doc: ProseMirrorNode, pos: number): TableTarget | null {
  const clamped = Math.max(0, Math.min(pos, doc.content.size));
  const $pos = doc.resolve(clamped);

  let cellDepth = -1;
  let tableDepth = -1;

  for (let d = $pos.depth; d >= 1; d -= 1) {
    const role = $pos.node(d).type.spec.tableRole;
    if (cellDepth < 0 && (role === 'cell' || role === 'header_cell')) {
      cellDepth = d;
    }
    if (role === 'table') {
      tableDepth = d;
      break;
    }
  }

  if (tableDepth < 0) return null;
  const tablePos = $pos.before(tableDepth);
  const tableNode = $pos.node(tableDepth);
  const map = TableMap.get(tableNode);
  if (map.width === 0 || map.height === 0) return null;

  let cellPos: number;
  let cellNode: ProseMirrorNode;
  if (cellDepth >= 0) {
    cellPos = $pos.before(cellDepth);
    cellNode = $pos.node(cellDepth);
  } else {
    const rel = map.positionAt(0, 0, tableNode);
    cellPos = tablePos + 1 + rel;
    const resolvedCell = doc.nodeAt(cellPos);
    if (!resolvedCell) return null;
    cellNode = resolvedCell;
  }

  const relCellPos = cellPos - (tablePos + 1);
  const rect = map.findCell(relCellPos);
  return {
    tablePos,
    tableNode,
    cellPos,
    cellNode,
    rowIndex: rect.top,
    colIndex: rect.left,
    rowCount: map.height,
    colCount: map.width,
    isHeaderRow: isRowHeaderEnabled(tableNode, map)
  };
}

/** Resolve the table target at the editor's active selection. */
export function resolveActiveTableTarget(editor: Editor): TableTarget | null {
  if (editor.isDestroyed) return null;
  return resolveTableTarget(editor.state.doc, editor.state.selection.from);
}

/** Return a position inside the first cell of the last row or last column of a table. */
export function getEdgeCellPos(
  doc: ProseMirrorNode,
  tablePos: number,
  edge: 'lastRow' | 'lastCol'
): number | null {
  const tableNode = doc.nodeAt(tablePos);
  if (!tableNode || tableNode.type.spec.tableRole !== 'table') return null;
  const map = TableMap.get(tableNode);
  if (map.width === 0 || map.height === 0) return null;
  const row = edge === 'lastRow' ? map.height - 1 : 0;
  const col = edge === 'lastCol' ? map.width - 1 : 0;
  const relPos = map.positionAt(row, col, tableNode);
  return Math.min(tablePos + 1 + relPos + 1, doc.content.size);
}

function setSelectionAtCell(tr: Transaction, tablePos: number, row: number, col: number): void {
  const mappedTablePos = tr.mapping.map(tablePos);
  const updatedTable = tr.doc.nodeAt(mappedTablePos);
  if (!updatedTable || updatedTable.type.spec.tableRole !== 'table') return;
  const newMap = TableMap.get(updatedTable);
  if (newMap.width === 0 || newMap.height === 0) return;
  const safeRow = Math.max(0, Math.min(row, newMap.height - 1));
  const safeCol = Math.max(0, Math.min(col, newMap.width - 1));
  const destCellPos = mappedTablePos + 1 + newMap.positionAt(safeRow, safeCol, updatedTable);
  const resolved = tr.doc.resolve(Math.min(destCellPos + 1, tr.doc.content.size));
  tr.setSelection(TextSelection.near(resolved));
}

function deleteTableFromTransaction(
  tr: Transaction,
  tablePos: number,
  tableNode: ProseMirrorNode
): boolean {
  if (tr.doc.childCount <= 1) {
    const paragraph = tr.doc.type.schema.nodes.paragraph?.create();
    if (!paragraph) return false;
    tr.replaceWith(0, tr.doc.content.size, paragraph);
    tr.setSelection(TextSelection.create(tr.doc, 1));
    return true;
  }

  tr.delete(tablePos, tablePos + tableNode.nodeSize);
  const safePos = Math.min(tablePos, tr.doc.content.size);
  tr.setSelection(Selection.near(tr.doc.resolve(safePos)));
  return true;
}

function getSelectionRectInTable(editor: Editor, tablePos: number, map: TableMap): CellRect | null {
  const selection = editor.state.selection;
  if (!(selection instanceof CellSelection)) return null;
  // `$anchorCell` resolves inside `tableRow`, so `start(-1)` is `tablePos + 1`.
  const selectionTablePos = selection.$anchorCell.start(-1) - 1;
  if (selectionTablePos !== tablePos) return null;
  const tableStart = tablePos + 1;
  const rect = map.rectBetween(
    selection.$anchorCell.pos - tableStart,
    selection.$headCell.pos - tableStart
  );
  return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
}

function resolveActionRange(
  editor: Editor,
  target: TableTarget,
  map: TableMap,
  options: ExecuteTableActionOptions
): CellRect {
  const scope: TableSelectionScope =
    options.selectionScope ?? (options.cellPos === undefined ? 'always' : 'ifInside');
  if (scope !== 'never') {
    const selRect = getSelectionRectInTable(editor, target.tablePos, map);
    if (selRect) {
      const isInside =
        target.rowIndex >= selRect.top &&
        target.rowIndex < selRect.bottom &&
        target.colIndex >= selRect.left &&
        target.colIndex < selRect.right;
      if (scope === 'always' || isInside) {
        return selRect;
      }
    }
  }
  return {
    top: target.rowIndex,
    bottom: target.rowIndex + 1,
    left: target.colIndex,
    right: target.colIndex + 1
  };
}

function setCellTypeAt(
  tr: Transaction,
  tablePos: number,
  row: number,
  col: number,
  cellType: NodeType | undefined
): void {
  if (!cellType) return;
  const table = tr.doc.nodeAt(tablePos);
  if (!table || table.type.spec.tableRole !== 'table') return;
  const map = TableMap.get(table);
  if (row < 0 || row >= map.height || col < 0 || col >= map.width) return;
  const absPos = tablePos + 1 + map.map[row * map.width + col];
  const cell = tr.doc.nodeAt(absPos);
  if (cell && cell.type !== cellType) {
    tr.setNodeMarkup(absPos, cellType, cell.attrs);
  }
}

function setRowCellTypes(
  tr: Transaction,
  tablePos: number,
  row: number,
  resolveType: (col: number) => NodeType | undefined
): void {
  const table = tr.doc.nodeAt(tablePos);
  if (!table || table.type.spec.tableRole !== 'table') return;
  const map = TableMap.get(table);
  if (row < 0 || row >= map.height) return;
  const seen = new Set<number>();
  for (let col = 0; col < map.width; col += 1) {
    const relPos = map.map[row * map.width + col];
    if (seen.has(relPos)) continue;
    seen.add(relPos);
    const nextType = resolveType(col);
    if (!nextType) continue;
    const absPos = tablePos + 1 + relPos;
    const cell = tr.doc.nodeAt(absPos);
    if (cell && cell.type !== nextType) {
      tr.setNodeMarkup(absPos, nextType, cell.attrs);
    }
  }
}

function dispatchIsolatedTableTransaction(editor: Editor, tr: Transaction): void {
  closeHistory(tr);
  editor.view.dispatch(tr.scrollIntoView());
  // Close history after the action too so subsequent typing or actions within 500 ms start a fresh undo group.
  // Keep `skipTrailingNode` so TrailingNode does not append a separate undoable paragraph step.
  editor.view.dispatch(closeHistory(editor.state.tr).setMeta('skipTrailingNode', true));
  editor.view.focus();
}

/**
 * Execute a table structural action as a single isolated undoable ProseMirror transaction.
 * Deletes the last remaining row/column by removing the table cleanly.
 */
export function executeTableAction(
  editor: Editor,
  action: TableActionKind,
  options: ExecuteTableActionOptions = {}
): boolean {
  if (editor.isDestroyed || !editor.isEditable) return false;

  const { state } = editor;
  const tr = state.tr.setMeta('skipTrailingNode', true);

  if (options.deleteRange) {
    tr.delete(options.deleteRange.from, options.deleteRange.to);
  }

  const rawTargetPos =
    options.cellPos !== undefined
      ? tr.mapping.map(options.cellPos)
      : options.deleteRange
        ? tr.mapping.map(options.deleteRange.from)
        : tr.selection.from;
  const target = resolveTableTarget(tr.doc, rawTargetPos);
  if (!target) return false;

  const tableStart = target.tablePos + 1;
  const map = TableMap.get(target.tableNode);
  const range = resolveActionRange(editor, target, map, options);
  const types = tableNodeTypes(tr.doc.type.schema);

  switch (action) {
    case 'addRowAbove': {
      const insertAt = range.top;
      const realHeaderCols =
        insertAt === 0 && target.isHeaderRow
          ? Array.from({ length: map.width }, (_, col) =>
              isRealHeaderColumn(target.tableNode, map, col)
            )
          : null;
      addRow(tr, { map, tableStart, table: target.tableNode, ...range }, insertAt);
      if (realHeaderCols) {
        // Keep row 0 as the header row and convert displaced row 1 cells (outside real header columns) to data cells.
        setRowCellTypes(tr, target.tablePos, 0, () => types.header_cell);
        setRowCellTypes(tr, target.tablePos, 1, col =>
          realHeaderCols[col] ? types.header_cell : types.cell
        );
      }
      setSelectionAtCell(tr, target.tablePos, insertAt, range.left);
      break;
    }

    case 'addRowBelow': {
      const insertAt = range.bottom;
      addRow(tr, { map, tableStart, table: target.tableNode, ...range }, insertAt);
      setSelectionAtCell(tr, target.tablePos, insertAt, range.left);
      break;
    }

    case 'addColumnLeft': {
      const insertAt = range.left;
      addColumn(tr, { map, tableStart, table: target.tableNode, ...range }, insertAt);
      if (target.isHeaderRow && map.height === 1) {
        setCellTypeAt(tr, target.tablePos, 0, insertAt, types.header_cell);
      }
      setSelectionAtCell(tr, target.tablePos, range.top, insertAt);
      break;
    }

    case 'addColumnRight': {
      const insertAt = range.right;
      addColumn(tr, { map, tableStart, table: target.tableNode, ...range }, insertAt);
      if (target.isHeaderRow && map.height === 1) {
        setCellTypeAt(tr, target.tablePos, 0, insertAt, types.header_cell);
      }
      setSelectionAtCell(tr, target.tablePos, range.top, insertAt);
      break;
    }

    case 'toggleHeaderRow': {
      const nextCellType = target.isHeaderRow ? types.cell : types.header_cell;
      setRowCellTypes(tr, target.tablePos, 0, () => nextCellType);
      setSelectionAtCell(tr, target.tablePos, range.top, range.left);
      break;
    }

    case 'deleteRow': {
      if (range.top === 0 && range.bottom >= map.height) {
        if (!deleteTableFromTransaction(tr, target.tablePos, target.tableNode)) return false;
        break;
      }
      for (let row = range.bottom - 1; row >= range.top; row -= 1) {
        const currentTable = tr.doc.nodeAt(target.tablePos);
        if (!currentTable) break;
        const currentMap = TableMap.get(currentTable);
        removeRow(
          tr,
          {
            map: currentMap,
            tableStart,
            table: currentTable,
            left: 0,
            right: currentMap.width,
            top: row,
            bottom: row + 1
          },
          row
        );
      }
      setSelectionAtCell(tr, target.tablePos, range.top, range.left);
      break;
    }

    case 'deleteColumn': {
      if (range.left === 0 && range.right >= map.width) {
        if (!deleteTableFromTransaction(tr, target.tablePos, target.tableNode)) return false;
        break;
      }
      for (let col = range.right - 1; col >= range.left; col -= 1) {
        const currentTable = tr.doc.nodeAt(target.tablePos);
        if (!currentTable) break;
        const currentMap = TableMap.get(currentTable);
        removeColumn(
          tr,
          {
            map: currentMap,
            tableStart,
            table: currentTable,
            left: col,
            right: col + 1,
            top: 0,
            bottom: currentMap.height
          },
          col
        );
      }
      setSelectionAtCell(tr, target.tablePos, range.top, range.left);
      break;
    }

    case 'deleteTable': {
      if (!deleteTableFromTransaction(tr, target.tablePos, target.tableNode)) return false;
      break;
    }

    default:
      return action satisfies never;
  }

  dispatchIsolatedTableTransaction(editor, tr);
  return true;
}

function makeTableSlashCommand(
  id: string,
  title: string,
  description: string,
  keywords: string[],
  icon: ReturnType<typeof createElement>,
  action: TableActionKind
): SlashCommandItem {
  return {
    id,
    title,
    description,
    keywords,
    icon,
    command: (editor, range) => {
      executeTableAction(editor, action, { deleteRange: range });
    }
  };
}

export const TABLE_SLASH_COMMANDS: SlashCommandItem[] = [
  makeTableSlashCommand(
    'tableAddRowAbove',
    'Insert row above',
    'Add a row above the current row',
    ['table', 'row', 'above', 'insert', 'add'],
    createElement(ArrowUp, { size: 14 }),
    'addRowAbove'
  ),
  makeTableSlashCommand(
    'tableAddRowBelow',
    'Insert row below',
    'Add a row below the current row',
    ['table', 'row', 'below', 'insert', 'add'],
    createElement(ArrowDown, { size: 14 }),
    'addRowBelow'
  ),
  makeTableSlashCommand(
    'tableAddColumnLeft',
    'Insert column left',
    'Add a column to the left',
    ['table', 'column', 'col', 'left', 'insert', 'add'],
    createElement(ArrowLeft, { size: 14 }),
    'addColumnLeft'
  ),
  makeTableSlashCommand(
    'tableAddColumnRight',
    'Insert column right',
    'Add a column to the right',
    ['table', 'column', 'col', 'right', 'insert', 'add'],
    createElement(ArrowRight, { size: 14 }),
    'addColumnRight'
  ),
  makeTableSlashCommand(
    'tableToggleHeaderRow',
    'Toggle header row',
    'Toggle the first row as table header',
    ['table', 'header', 'row', 'toggle'],
    createElement(PanelTop, { size: 14 }),
    'toggleHeaderRow'
  ),
  makeTableSlashCommand(
    'tableDeleteRow',
    'Delete row',
    'Remove the current row',
    ['table', 'row', 'delete', 'remove'],
    createElement(Trash2, { size: 14 }),
    'deleteRow'
  ),
  makeTableSlashCommand(
    'tableDeleteColumn',
    'Delete column',
    'Remove the current column',
    ['table', 'column', 'col', 'delete', 'remove'],
    createElement(Trash2, { size: 14 }),
    'deleteColumn'
  ),
  makeTableSlashCommand(
    'tableDelete',
    'Delete table',
    'Remove the entire table',
    ['table', 'delete', 'remove'],
    createElement(Trash2, { size: 14 }),
    'deleteTable'
  )
];

/** Filter table slash commands by case-insensitive substring match. */
export function filterTableSlashCommands(query: string): SlashCommandItem[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return TABLE_SLASH_COMMANDS;
  return TABLE_SLASH_COMMANDS.filter(
    item =>
      item.title.toLowerCase().includes(normalized) ||
      item.description.toLowerCase().includes(normalized) ||
      item.keywords.some(kw => kw.includes(normalized))
  );
}
