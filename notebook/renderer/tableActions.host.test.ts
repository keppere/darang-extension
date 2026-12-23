// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  const handler: ProxyHandler<object> = {
    get: (_target, prop) => {
      if (prop === 'then') return undefined;
      return new Proxy(() => Promise.resolve(null), handler);
    }
  };
  w.window.electron = new Proxy({}, handler);
});

import { Editor } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { CellSelection, TableMap } from '@tiptap/pm/tables';
import type { NotebookDocumentV2, ProseMirrorDoc } from '@ext/notebook/shared/notebookTypes';
import { createNotebookEditorExtensions } from '@ext/notebook/renderer/notebookEditorExtensions';
import {
  executeTableAction,
  filterTableSlashCommands,
  getEdgeCellPos,
  resolveTableTarget
} from '@ext/notebook/renderer/tableActions';
import { serializeNotebookV2 } from '@ext/notebook/shared/notebookDocument';
import { validateNotebookJson } from '@ext/notebook/renderer/notebookSerialization';

function makeSoleTableDoc(rows = 2, cols = 2, withHeaderRow = true): ProseMirrorDoc {
  const rowNodes = Array.from({ length: rows }, (_, r) => ({
    type: 'tableRow',
    content: Array.from({ length: cols }, (_, c) => ({
      type: withHeaderRow && r === 0 ? 'tableHeader' : 'tableCell',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: `R${r}C${c}` }] }]
    }))
  }));
  return {
    type: 'doc',
    content: [{ type: 'table', content: rowNodes }]
  };
}

function makeTableDoc(rows = 2, cols = 2, withHeaderRow = true): ProseMirrorDoc {
  const sole = makeSoleTableDoc(rows, cols, withHeaderRow);
  return {
    type: 'doc',
    content: [...sole.content, { type: 'paragraph' }]
  };
}

function getCellTexts(editor: Editor): string[][] {
  const table = editor.state.doc.firstChild;
  if (!table || table.type.name !== 'table') return [];
  const rows: string[][] = [];
  table.forEach(row => {
    const cells: string[] = [];
    row.forEach(cell => {
      cells.push(cell.textContent);
    });
    rows.push(cells);
  });
  return rows;
}

function getRowCellTypes(editor: Editor, rowIndex: number): string[] {
  const table = editor.state.doc.firstChild;
  if (!table || table.type.name !== 'table') return [];
  const row = table.child(rowIndex);
  const types: string[] = [];
  row.forEach(cell => types.push(cell.type.name));
  return types;
}

function posInsideCell(editor: Editor, row: number, col: number): number {
  const tablePos = 0;
  const table = editor.state.doc.nodeAt(tablePos);
  if (!table) throw new Error('Missing table');
  const map = TableMap.get(table);
  const relPos = map.positionAt(row, col, table);
  return tablePos + 1 + relPos + 2;
}

const activeEditors: Editor[] = [];

function createTestEditor(doc: ProseMirrorDoc): Editor {
  const editor = new Editor({
    extensions: createNotebookEditorExtensions(),
    content: doc
  });
  activeEditors.push(editor);
  return editor;
}

afterEach(() => {
  while (activeEditors.length > 0) {
    activeEditors.pop()?.destroy();
  }
});

describe('tableActions', () => {
  it('resolves table target row/col coordinates and header state accurately', () => {
    const editor = createTestEditor(makeTableDoc(3, 3, true));
    const cellPos = posInsideCell(editor, 1, 2);
    const target = resolveTableTarget(editor.state.doc, cellPos);
    expect(target).not.toBeNull();
    expect(target!.rowIndex).toBe(1);
    expect(target!.colIndex).toBe(2);
    expect(target!.rowCount).toBe(3);
    expect(target!.colCount).toBe(3);
    expect(target!.isHeaderRow).toBe(true);
  });

  it('inserts rows above/below and columns left/right in a single undo step each', () => {
    const editor = createTestEditor(makeTableDoc(2, 2, true));
    const initialJson = editor.getJSON();

    // Insert row below from (1, 0)
    editor.commands.setTextSelection(posInsideCell(editor, 1, 0));
    expect(executeTableAction(editor, 'addRowBelow')).toBe(true);
    expect(getCellTexts(editor)).toEqual([
      ['R0C0', 'R0C1'],
      ['R1C0', 'R1C1'],
      ['', '']
    ]);
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getJSON()).toEqual(initialJson);

    // Insert row above from (1, 1)
    editor.commands.setTextSelection(posInsideCell(editor, 1, 1));
    expect(executeTableAction(editor, 'addRowAbove')).toBe(true);
    expect(getCellTexts(editor)).toEqual([
      ['R0C0', 'R0C1'],
      ['', ''],
      ['R1C0', 'R1C1']
    ]);
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getJSON()).toEqual(initialJson);

    // Insert column left from (1, 1)
    editor.commands.setTextSelection(posInsideCell(editor, 1, 1));
    expect(executeTableAction(editor, 'addColumnLeft')).toBe(true);
    expect(getCellTexts(editor)).toEqual([
      ['R0C0', '', 'R0C1'],
      ['R1C0', '', 'R1C1']
    ]);
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getJSON()).toEqual(initialJson);

    // Insert column right from (0, 0)
    editor.commands.setTextSelection(posInsideCell(editor, 0, 0));
    expect(executeTableAction(editor, 'addColumnRight')).toBe(true);
    expect(getCellTexts(editor)).toEqual([
      ['R0C0', '', 'R0C1'],
      ['R1C0', '', 'R1C1']
    ]);
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getJSON()).toEqual(initialJson);
  });

  it('targets a specific hovered cellPos without moving caret first and remains one undo step', () => {
    const editor = createTestEditor(makeTableDoc(2, 3, true));
    // Caret stays in (0, 0), action targets column 2 via cellPos
    editor.commands.setTextSelection(posInsideCell(editor, 0, 0));
    const hoveredPos = posInsideCell(editor, 1, 2);

    expect(executeTableAction(editor, 'deleteColumn', { cellPos: hoveredPos })).toBe(true);
    expect(getCellTexts(editor)).toEqual([
      ['R0C0', 'R0C1'],
      ['R1C0', 'R1C1']
    ]);

    expect(editor.commands.undo()).toBe(true);
    expect(getCellTexts(editor)).toEqual([
      ['R0C0', 'R0C1', 'R0C2'],
      ['R1C0', 'R1C1', 'R1C2']
    ]);
  });

  it('inserts at table bottom/right edge when targetEdge="last"', () => {
    const editor = createTestEditor(makeTableDoc(2, 2, true));
    editor.commands.setTextSelection(posInsideCell(editor, 0, 0));

    const lastRowEdgePos = getEdgeCellPos(editor.state.doc, 0, 'lastRow');
    expect(lastRowEdgePos).not.toBeNull();
    expect(executeTableAction(editor, 'addRowBelow', { cellPos: lastRowEdgePos! })).toBe(true);
    expect(getCellTexts(editor)).toEqual([
      ['R0C0', 'R0C1'],
      ['R1C0', 'R1C1'],
      ['', '']
    ]);

    const lastColEdgePos = getEdgeCellPos(editor.state.doc, 0, 'lastCol');
    expect(lastColEdgePos).not.toBeNull();
    expect(executeTableAction(editor, 'addColumnRight', { cellPos: lastColEdgePos! })).toBe(true);
    expect(getCellTexts(editor)).toEqual([
      ['R0C0', 'R0C1', ''],
      ['R1C0', 'R1C1', ''],
      ['', '', '']
    ]);
  });

  it('deletes rows and columns cleanly and deletes the table when removing the last remaining row or column', () => {
    // 1-row table: deleting row removes the table and leaves a clean empty paragraph (1 undo step)
    const singleRowEditor = createTestEditor(makeSoleTableDoc(1, 2, true));
    singleRowEditor.commands.setTextSelection(posInsideCell(singleRowEditor, 0, 0));
    expect(executeTableAction(singleRowEditor, 'deleteRow')).toBe(true);
    expect(singleRowEditor.getJSON().content?.map(n => n.type)).toEqual(['paragraph']);
    expect(singleRowEditor.commands.undo()).toBe(true);
    expect(getCellTexts(singleRowEditor)).toEqual([['R0C0', 'R0C1']]);

    // 1-col table: deleting column removes the table and leaves a clean empty paragraph (1 undo step)
    const singleColEditor = createTestEditor(makeSoleTableDoc(2, 1, true));
    singleColEditor.commands.setTextSelection(posInsideCell(singleColEditor, 1, 0));
    expect(executeTableAction(singleColEditor, 'deleteColumn')).toBe(true);
    expect(singleColEditor.getJSON().content?.map(n => n.type)).toEqual(['paragraph']);
    expect(singleColEditor.commands.undo()).toBe(true);
    expect(getCellTexts(singleColEditor)).toEqual([['R0C0'], ['R1C0']]);

    // All rows selected via CellSelection: deleting row removes the table cleanly
    const multiRowEditor = createTestEditor(makeSoleTableDoc(2, 2, true));
    const table = multiRowEditor.state.doc.firstChild!;
    const map = TableMap.get(table);
    const firstCell = 1 + map.positionAt(0, 0, table);
    const lastCell = 1 + map.positionAt(1, 1, table);
    multiRowEditor.view.dispatch(
      multiRowEditor.state.tr.setSelection(
        CellSelection.create(multiRowEditor.state.doc, firstCell, lastCell)
      )
    );
    expect(executeTableAction(multiRowEditor, 'deleteRow')).toBe(true);
    expect(multiRowEditor.getJSON().content?.map(n => n.type)).toEqual(['paragraph']);
  });

  it('deletes table between sibling paragraphs without leaving extra gaps in one undo step', () => {
    const doc: ProseMirrorDoc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Before' }] },
        ...makeSoleTableDoc(2, 2, true).content,
        { type: 'paragraph', content: [{ type: 'text', text: 'After' }] }
      ]
    };
    const editor = createTestEditor(doc);
    const tablePos = editor.state.doc.firstChild!.nodeSize;
    const cellPos = tablePos + 1 + 2;
    expect(executeTableAction(editor, 'deleteTable', { cellPos })).toBe(true);
    expect(editor.getJSON().content?.map(n => n.type)).toEqual(['paragraph', 'paragraph']);
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getJSON().content?.map(n => n.type)).toEqual(['paragraph', 'table', 'paragraph']);
  });

  it('toggles header row in one undo step and round-trips through NotebookDocumentV2 stored JSON', () => {
    const editor = createTestEditor(makeTableDoc(2, 2, true));
    editor.commands.setTextSelection(posInsideCell(editor, 1, 0));

    expect(getRowCellTypes(editor, 0)).toEqual(['tableHeader', 'tableHeader']);
    expect(executeTableAction(editor, 'toggleHeaderRow')).toBe(true);
    expect(getRowCellTypes(editor, 0)).toEqual(['tableCell', 'tableCell']);

    // Stored format round-trip (NotebookDocumentV2 JSON -> validateNotebookJson) preserves headerless row 0
    const saved: NotebookDocumentV2 = {
      version: 2,
      title: 'Headerless Table',
      doc: editor.getJSON() as ProseMirrorDoc,
      createdAt: '2026-11-26T10:00:00.000Z',
      updatedAt: '2026-11-26T10:00:00.000Z'
    };
    const reloaded = validateNotebookJson(serializeNotebookV2(saved), 'cloud');
    expect(reloaded.ok).toBe(true);
    if (reloaded.ok) {
      const firstRow = reloaded.doc.doc.content[0].content?.[0];
      expect(firstRow?.content?.map(c => c.type)).toEqual(['tableCell', 'tableCell']);
    }

    // 1 undo step restores tableHeader
    expect(editor.commands.undo()).toBe(true);
    expect(getRowCellTypes(editor, 0)).toEqual(['tableHeader', 'tableHeader']);
  });

  it('executes slash commands (deleteRange + table action) in one undo step', () => {
    const editor = createTestEditor(makeTableDoc(2, 2, true));
    const cellStart = posInsideCell(editor, 1, 0);
    // Type `/row` at end of cell R1C0
    const endPos = cellStart + 'R1C0'.length;
    editor.view.dispatch(editor.state.tr.insertText('/row', endPos));
    editor.view.dispatch(closeHistory(editor.state.tr));
    const range = { from: endPos, to: endPos + '/row'.length };

    const items = filterTableSlashCommands('below');
    expect(items.some(i => i.id === 'tableAddRowBelow')).toBe(true);
    const addBelow = items.find(i => i.id === 'tableAddRowBelow')!;
    addBelow.command(editor, range);

    expect(getCellTexts(editor)).toEqual([
      ['R0C0', 'R0C1'],
      ['R1C0', 'R1C1'],
      ['', '']
    ]);
    // 1 undo step reverts both the row insertion and the /row deletion back to `R1C0/row`
    expect(editor.commands.undo()).toBe(true);
    expect(getCellTexts(editor)).toEqual([
      ['R0C0', 'R0C1'],
      ['R1C0/row', 'R1C1']
    ]);
  });

  it('F1: isolates every table action into its own undo step from rapid preceding/following actions and typing', () => {
    const editor = createTestEditor(makeTableDoc(3, 3, true));
    const cell00 = posInsideCell(editor, 0, 0);
    editor.commands.setTextSelection(cell00 + 'R0C0'.length);
    editor.view.dispatch(editor.state.tr.insertText('TypedBefore', cell00 + 'R0C0'.length));

    // Rapid consecutive actions without manual closeHistory
    expect(executeTableAction(editor, 'deleteRow', { cellPos: posInsideCell(editor, 2, 0) })).toBe(
      true
    );
    expect(
      executeTableAction(editor, 'deleteColumn', { cellPos: posInsideCell(editor, 0, 2) })
    ).toBe(true);
    expect(executeTableAction(editor, 'toggleHeaderRow')).toBe(true);
    expect(executeTableAction(editor, 'addRowBelow')).toBe(true);

    // Immediate typing right after table action
    const afterPos = posInsideCell(editor, 1, 0);
    editor.view.dispatch(editor.state.tr.insertText('TypedAfter', afterPos));

    expect(getCellTexts(editor)).toEqual([
      ['R0C0TypedBefore', 'R0C1'],
      ['TypedAfter', ''],
      ['R1C0', 'R1C1']
    ]);
    expect(getRowCellTypes(editor, 0)).toEqual(['tableCell', 'tableCell']);

    // 1st undo: only 'TypedAfter'
    expect(editor.commands.undo()).toBe(true);
    expect(getCellTexts(editor)).toEqual([
      ['R0C0TypedBefore', 'R0C1'],
      ['', ''],
      ['R1C0', 'R1C1']
    ]);

    // 2nd undo: only addRowBelow
    expect(editor.commands.undo()).toBe(true);
    expect(getCellTexts(editor)).toEqual([
      ['R0C0TypedBefore', 'R0C1'],
      ['R1C0', 'R1C1']
    ]);

    // 3rd undo: only toggleHeaderRow
    expect(editor.commands.undo()).toBe(true);
    expect(getRowCellTypes(editor, 0)).toEqual(['tableHeader', 'tableHeader']);

    // 4th undo: only deleteColumn
    expect(editor.commands.undo()).toBe(true);
    expect(getCellTexts(editor)).toEqual([
      ['R0C0TypedBefore', 'R0C1', 'R0C2'],
      ['R1C0', 'R1C1', 'R1C2']
    ]);

    // 5th undo: only deleteRow
    expect(editor.commands.undo()).toBe(true);
    expect(getCellTexts(editor)).toEqual([
      ['R0C0TypedBefore', 'R0C1', 'R0C2'],
      ['R1C0', 'R1C1', 'R1C2'],
      ['R2C0', 'R2C1', 'R2C2']
    ]);

    // 6th undo: TypedBefore
    expect(editor.commands.undo()).toBe(true);
    expect(getCellTexts(editor)[0][0]).toBe('R0C0');
  });

  it('F1: isolates slash command execution from typing right before and right after without manual closeHistory', () => {
    const editor = createTestEditor(makeTableDoc(2, 2, true));
    const endPos = posInsideCell(editor, 1, 0) + 'R1C0'.length;
    editor.view.dispatch(editor.state.tr.insertText('/row', endPos));
    const range = { from: endPos, to: endPos + '/row'.length };

    const addBelow = filterTableSlashCommands('below').find(i => i.id === 'tableAddRowBelow')!;
    addBelow.command(editor, range);
    editor.view.dispatch(editor.state.tr.insertText('NextCell', posInsideCell(editor, 2, 0)));

    expect(editor.commands.undo()).toBe(true);
    expect(getCellTexts(editor)).toEqual([
      ['R0C0', 'R0C1'],
      ['R1C0', 'R1C1'],
      ['', '']
    ]);

    expect(editor.commands.undo()).toBe(true);
    expect(getCellTexts(editor)).toEqual([
      ['R0C0', 'R0C1'],
      ['R1C0/row', 'R1C1']
    ]);

    expect(editor.commands.undo()).toBe(true);
    expect(getCellTexts(editor)).toEqual([
      ['R0C0', 'R0C1'],
      ['R1C0', 'R1C1']
    ]);
  });

  it('F2: acts on all selected rows/cols in CellSelection, isolates hovered outside cells, and inserts outside selection', () => {
    const selectRect = (editor: Editor, r1: number, c1: number, r2: number, c2: number) => {
      const table = editor.state.doc.firstChild!;
      const map = TableMap.get(table);
      editor.view.dispatch(
        editor.state.tr.setSelection(
          CellSelection.create(
            editor.state.doc,
            1 + map.positionAt(r1, c1, table),
            1 + map.positionAt(r2, c2, table)
          )
        )
      );
    };

    // 1. Delete rows with selectionScope 'ifInside' when cellPos is inside CellSelection
    const delRowsEditor = createTestEditor(makeTableDoc(3, 3, true));
    selectRect(delRowsEditor, 0, 0, 1, 1);
    expect(
      executeTableAction(delRowsEditor, 'deleteRow', {
        cellPos: posInsideCell(delRowsEditor, 1, 1),
        selectionScope: 'ifInside'
      })
    ).toBe(true);
    expect(getCellTexts(delRowsEditor)).toEqual([['R2C0', 'R2C1', 'R2C2']]);

    // 2. Delete columns with selectionScope 'always' even if cellPos points to a cell outside selection
    const delColsEditor = createTestEditor(makeTableDoc(3, 3, true));
    selectRect(delColsEditor, 0, 0, 1, 1);
    expect(
      executeTableAction(delColsEditor, 'deleteColumn', {
        cellPos: posInsideCell(delColsEditor, 2, 2),
        selectionScope: 'always'
      })
    ).toBe(true);
    expect(getCellTexts(delColsEditor)).toEqual([['R0C2'], ['R1C2'], ['R2C2']]);

    // 3. Hovering a cell outside the selection with 'ifInside' acts on that single cell only
    const outsideRowEditor = createTestEditor(makeTableDoc(3, 3, true));
    selectRect(outsideRowEditor, 0, 0, 1, 1);
    expect(
      executeTableAction(outsideRowEditor, 'deleteRow', {
        cellPos: posInsideCell(outsideRowEditor, 2, 2),
        selectionScope: 'ifInside'
      })
    ).toBe(true);
    expect(getCellTexts(outsideRowEditor)).toEqual([
      ['R0C0', 'R0C1', 'R0C2'],
      ['R1C0', 'R1C1', 'R1C2']
    ]);

    const outsideColSameRowEditor = createTestEditor(makeTableDoc(3, 3, true));
    selectRect(outsideColSameRowEditor, 0, 0, 1, 1);
    expect(
      executeTableAction(outsideColSameRowEditor, 'deleteColumn', {
        cellPos: posInsideCell(outsideColSameRowEditor, 0, 2),
        selectionScope: 'ifInside'
      })
    ).toBe(true);
    expect(getCellTexts(outsideColSameRowEditor)).toEqual([
      ['R0C0', 'R0C1'],
      ['R1C0', 'R1C1'],
      ['R2C0', 'R2C1']
    ]);

    // 4. Insert actions with multi-cell selection insert outside the selection (never splitting it)
    const insertEditor = createTestEditor(makeTableDoc(4, 4, true));
    selectRect(insertEditor, 1, 1, 2, 2);
    expect(
      executeTableAction(insertEditor, 'addRowBelow', {
        cellPos: posInsideCell(insertEditor, 1, 1),
        selectionScope: 'always'
      })
    ).toBe(true);
    expect(getCellTexts(insertEditor)).toEqual([
      ['R0C0', 'R0C1', 'R0C2', 'R0C3'],
      ['R1C0', 'R1C1', 'R1C2', 'R1C3'],
      ['R2C0', 'R2C1', 'R2C2', 'R2C3'],
      ['', '', '', ''],
      ['R3C0', 'R3C1', 'R3C2', 'R3C3']
    ]);
    expect(insertEditor.commands.undo()).toBe(true);

    selectRect(insertEditor, 1, 1, 2, 2);
    expect(
      executeTableAction(insertEditor, 'addColumnRight', {
        cellPos: posInsideCell(insertEditor, 1, 1),
        selectionScope: 'always'
      })
    ).toBe(true);
    expect(getCellTexts(insertEditor)[1]).toEqual(['R1C0', 'R1C1', 'R1C2', '', 'R1C3']);
  });

  it('F3: keeps row 0 as header and adds data cells below on 1x1, 1xN, and Mx1 header tables while preserving headerless and header-column tables', () => {
    // 1x1 header table: Insert column right + Insert row below -> row 0 TH, row 1 TD
    const oneByOne = createTestEditor(makeTableDoc(1, 1, true));
    oneByOne.commands.setTextSelection(posInsideCell(oneByOne, 0, 0));
    expect(executeTableAction(oneByOne, 'addColumnRight')).toBe(true);
    expect(getRowCellTypes(oneByOne, 0)).toEqual(['tableHeader', 'tableHeader']);
    expect(executeTableAction(oneByOne, 'addRowBelow')).toBe(true);
    expect(getRowCellTypes(oneByOne, 0)).toEqual(['tableHeader', 'tableHeader']);
    expect(getRowCellTypes(oneByOne, 1)).toEqual(['tableCell', 'tableCell']);

    // 1x1 header table: Insert column left -> both TH
    const oneByOneLeft = createTestEditor(makeTableDoc(1, 1, true));
    oneByOneLeft.commands.setTextSelection(posInsideCell(oneByOneLeft, 0, 0));
    expect(executeTableAction(oneByOneLeft, 'addColumnLeft')).toBe(true);
    expect(getRowCellTypes(oneByOneLeft, 0)).toEqual(['tableHeader', 'tableHeader']);

    // 1x1 header table: Insert row above -> row 0 TH, row 1 TD with original content
    const oneByOneAbove = createTestEditor(makeTableDoc(1, 1, true));
    oneByOneAbove.commands.setTextSelection(posInsideCell(oneByOneAbove, 0, 0));
    expect(executeTableAction(oneByOneAbove, 'addRowAbove')).toBe(true);
    expect(getRowCellTypes(oneByOneAbove, 0)).toEqual(['tableHeader']);
    expect(getRowCellTypes(oneByOneAbove, 1)).toEqual(['tableCell']);
    expect(getCellTexts(oneByOneAbove)).toEqual([[''], ['R0C0']]);

    // Single-row 1x3 header table: Insert column left/right keep all row 0 cells as TH
    const singleRow = createTestEditor(makeTableDoc(1, 3, true));
    singleRow.commands.setTextSelection(posInsideCell(singleRow, 0, 2));
    expect(executeTableAction(singleRow, 'addColumnRight')).toBe(true);
    expect(getRowCellTypes(singleRow, 0)).toEqual([
      'tableHeader',
      'tableHeader',
      'tableHeader',
      'tableHeader'
    ]);
    singleRow.commands.setTextSelection(posInsideCell(singleRow, 0, 0));
    expect(executeTableAction(singleRow, 'addColumnLeft')).toBe(true);
    expect(getRowCellTypes(singleRow, 0)).toEqual([
      'tableHeader',
      'tableHeader',
      'tableHeader',
      'tableHeader',
      'tableHeader'
    ]);

    // Single-column 2x1 header table: Insert column right/left + Insert row above
    const singleCol = createTestEditor(makeTableDoc(2, 1, true));
    singleCol.commands.setTextSelection(posInsideCell(singleCol, 0, 0));
    expect(executeTableAction(singleCol, 'addColumnRight')).toBe(true);
    expect(getRowCellTypes(singleCol, 0)).toEqual(['tableHeader', 'tableHeader']);
    expect(getRowCellTypes(singleCol, 1)).toEqual(['tableCell', 'tableCell']);
    singleCol.commands.setTextSelection(posInsideCell(singleCol, 0, 0));
    expect(executeTableAction(singleCol, 'addRowAbove')).toBe(true);
    expect(getRowCellTypes(singleCol, 0)).toEqual(['tableHeader', 'tableHeader']);
    expect(getRowCellTypes(singleCol, 1)).toEqual(['tableCell', 'tableCell']);
    expect(getRowCellTypes(singleCol, 2)).toEqual(['tableCell', 'tableCell']);

    // Headerless 1x1 table: all inserts produce tableCell only
    const headerless = createTestEditor(makeTableDoc(1, 1, false));
    headerless.commands.setTextSelection(posInsideCell(headerless, 0, 0));
    expect(executeTableAction(headerless, 'addColumnRight')).toBe(true);
    expect(executeTableAction(headerless, 'addRowAbove')).toBe(true);
    expect(getRowCellTypes(headerless, 0)).toEqual(['tableCell', 'tableCell']);
    expect(getRowCellTypes(headerless, 1)).toEqual(['tableCell', 'tableCell']);

    // Real header-column table (col 0 is all TH across 2 rows, col 1 is TD)
    const headerColDoc: ProseMirrorDoc = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableHeader',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'K0' }] }]
                },
                {
                  type: 'tableCell',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'V0' }] }]
                }
              ]
            },
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableHeader',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'K1' }] }]
                },
                {
                  type: 'tableCell',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'V1' }] }]
                }
              ]
            }
          ]
        },
        { type: 'paragraph' }
      ]
    };
    const headerCol = createTestEditor(headerColDoc);
    headerCol.commands.setTextSelection(posInsideCell(headerCol, 0, 0));
    expect(executeTableAction(headerCol, 'addRowBelow')).toBe(true);
    expect(getRowCellTypes(headerCol, 1)).toEqual(['tableHeader', 'tableCell']);
    expect(executeTableAction(headerCol, 'addColumnRight')).toBe(true);
    expect(getRowCellTypes(headerCol, 0)).toEqual(['tableHeader', 'tableCell', 'tableCell']);
    expect(getRowCellTypes(headerCol, 1)).toEqual(['tableHeader', 'tableCell', 'tableCell']);

    // Both header-row and header-column table: Insert row above row 0 keeps row 0 TH and col 0 TH
    const bothHeadersDoc: ProseMirrorDoc = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableHeader',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Corner' }] }]
                },
                {
                  type: 'tableHeader',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'H1' }] }]
                }
              ]
            },
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableHeader',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R1' }] }]
                },
                {
                  type: 'tableCell',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'D1' }] }]
                }
              ]
            }
          ]
        },
        { type: 'paragraph' }
      ]
    };
    const bothHeaders = createTestEditor(bothHeadersDoc);
    bothHeaders.commands.setTextSelection(posInsideCell(bothHeaders, 0, 0));
    expect(executeTableAction(bothHeaders, 'addRowAbove')).toBe(true);
    expect(getRowCellTypes(bothHeaders, 0)).toEqual(['tableHeader', 'tableHeader']);
    expect(getRowCellTypes(bothHeaders, 1)).toEqual(['tableHeader', 'tableCell']);
    expect(getRowCellTypes(bothHeaders, 2)).toEqual(['tableHeader', 'tableCell']);
  });
});
