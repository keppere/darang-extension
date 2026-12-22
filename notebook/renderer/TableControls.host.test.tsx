// @vitest-environment happy-dom
import { StrictMode, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { EditorContent, useEditor } from '@tiptap/react';
import { TableMap, CellSelection } from '@tiptap/pm/tables';
import type { ProseMirrorDoc } from '@ext/notebook/shared/notebookTypes';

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

import { createNotebookEditorExtensions } from '@ext/notebook/renderer/notebookEditorExtensions';
import { TableControls } from '@ext/notebook/renderer/TableControls';

function makeTableDoc(rows = 2, cols = 2, withHeaderRow = true): ProseMirrorDoc {
  const rowNodes = Array.from({ length: rows }, (_, r) => ({
    type: 'tableRow',
    content: Array.from({ length: cols }, (_, c) => ({
      type: withHeaderRow && r === 0 ? 'tableHeader' : 'tableCell',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: `R${r}C${c}` }] }]
    }))
  }));
  return {
    type: 'doc',
    content: [{ type: 'table', content: rowNodes }, { type: 'paragraph' }]
  };
}

function posInsideCell(editor: Editor, row: number, col: number): number {
  const table = editor.state.doc.nodeAt(0);
  if (!table) throw new Error('Missing table');
  const map = TableMap.get(table);
  return 1 + map.positionAt(row, col, table) + 2;
}

function getCellTexts(editor: Editor): string[][] {
  const table = editor.state.doc.firstChild;
  if (!table || table.type.name !== 'table') return [];
  const rows: string[][] = [];
  table.forEach(row => {
    const cells: string[] = [];
    row.forEach(cell => cells.push(cell.textContent));
    rows.push(cells);
  });
  return rows;
}

function TableControlsHarness({
  initialDoc,
  onReady
}: {
  initialDoc: ProseMirrorDoc;
  onReady: (editor: Editor) => void;
}) {
  const [scrollerEl, setScrollerEl] = useState<HTMLDivElement | null>(null);
  const editor = useEditor({
    immediatelyRender: false,
    extensions: createNotebookEditorExtensions(),
    content: initialDoc,
    onCreate: ({ editor: created }) => onReady(created)
  });

  return (
    <div ref={setScrollerEl}>
      <div className="notebook-editor-host">
        <TableControls editor={editor} scrollerEl={scrollerEl} />
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}

beforeEach(() => {
  if (typeof Range !== 'undefined') {
    if (!Range.prototype.getClientRects) {
      Range.prototype.getClientRects = () =>
        ({
          length: 1,
          item: () => new DOMRect(10, 10, 50, 16),
          0: new DOMRect(10, 10, 50, 16),
          [Symbol.iterator]: function* () {
            yield new DOMRect(10, 10, 50, 16);
          }
        }) as unknown as DOMRectList;
    }
    if (!Range.prototype.getBoundingClientRect) {
      Range.prototype.getBoundingClientRect = () => new DOMRect(10, 10, 50, 16);
    }
  }
});

afterEach(() => {
  cleanup();
});

describe('TableControls', () => {
  it('mounts safely under React StrictMode and shows accessible controls when caret enters a table', async () => {
    let editorRef: Editor | null = null;
    render(
      <StrictMode>
        <TableControlsHarness
          initialDoc={makeTableDoc(2, 2, true)}
          onReady={ed => {
            editorRef = ed;
          }}
        />
      </StrictMode>
    );

    await waitFor(() => expect(editorRef).not.toBeNull());
    const editor = editorRef!;

    // Caret in trailing paragraph -> controls hidden
    const lastPos = editor.state.doc.content.size - 1;
    await act(async () => {
      editor.commands.setTextSelection(lastPos);
    });
    expect(screen.queryByTestId('notebook-table-menu-btn')).toBeNull();

    // Move caret into table cell -> controls appear with accessible names
    await act(async () => {
      editor.commands.setTextSelection(posInsideCell(editor, 0, 0));
    });

    expect(await screen.findByRole('button', { name: 'Table options' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Row options' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Column options' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Insert row below' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Insert column right' })).toBeDefined();
  });

  it('adds rows/columns via edge + buttons and runs menu actions as single undo steps', async () => {
    let editorRef: Editor | null = null;
    render(
      <TableControlsHarness
        initialDoc={makeTableDoc(2, 2, true)}
        onReady={ed => {
          editorRef = ed;
        }}
      />
    );

    await waitFor(() => expect(editorRef).not.toBeNull());
    const editor = editorRef!;

    await act(async () => {
      editor.commands.setTextSelection(posInsideCell(editor, 0, 0));
    });

    // Edge "+" row button appends a row at bottom
    const addRowBtn = await screen.findByTestId('notebook-table-add-row');
    fireEvent.click(addRowBtn);
    expect(getCellTexts(editor)).toEqual([
      ['R0C0', 'R0C1'],
      ['R1C0', 'R1C1'],
      ['', '']
    ]);
    await act(async () => {
      editor.commands.undo();
    });
    expect(getCellTexts(editor)).toEqual([
      ['R0C0', 'R0C1'],
      ['R1C0', 'R1C1']
    ]);

    // Edge "+" column button appends a column at right
    const addColBtn = screen.getByTestId('notebook-table-add-col');
    fireEvent.click(addColBtn);
    expect(getCellTexts(editor)).toEqual([
      ['R0C0', 'R0C1', ''],
      ['R1C0', 'R1C1', '']
    ]);

    // Open Row options menu -> Delete row
    fireEvent.click(screen.getByTestId('notebook-table-row-handle'));
    const deleteRowItem = await screen.findByRole('menuitem', { name: 'Delete row' });
    fireEvent.click(deleteRowItem);
    expect(getCellTexts(editor)).toEqual([['R1C0', 'R1C1', '']]);

    // Open Table options menu -> Toggle header row & Delete table
    fireEvent.click(screen.getByTestId('notebook-table-menu-btn'));
    const headerItem = await screen.findByRole('menuitem', { name: /Header row/i });
    fireEvent.click(headerItem);
    expect(editor.state.doc.firstChild?.firstChild?.firstChild?.type.name).toBe('tableHeader');

    fireEvent.click(screen.getByTestId('notebook-table-menu-btn'));
    const deleteTableItem = await screen.findByRole('menuitem', { name: 'Delete table' });
    fireEvent.click(deleteTableItem);
    expect(editor.state.doc.content.childCount).toBe(1);
    expect(editor.state.doc.firstChild?.type.name).toBe('paragraph');
  });

  it('opens Table options menu with Alt+Shift+T when caret is inside a table', async () => {
    let editorRef: Editor | null = null;
    render(
      <TableControlsHarness
        initialDoc={makeTableDoc(2, 2, true)}
        onReady={ed => {
          editorRef = ed;
        }}
      />
    );

    await waitFor(() => expect(editorRef).not.toBeNull());
    const editor = editorRef!;

    await act(async () => {
      editor.commands.setTextSelection(posInsideCell(editor, 1, 1));
    });

    await act(async () => {
      editor.view.dom.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'T',
          altKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true
        })
      );
    });

    expect(await screen.findByRole('menu')).toBeDefined();
    expect(screen.getByRole('menuitem', { name: 'Insert row above' })).toBeDefined();
    expect(screen.getByRole('menuitem', { name: 'Insert row below' })).toBeDefined();
    expect(screen.getByRole('menuitem', { name: 'Insert column left' })).toBeDefined();
    expect(screen.getByRole('menuitem', { name: 'Insert column right' })).toBeDefined();
    expect(screen.getByRole('menuitem', { name: /Header row/i })).toBeDefined();
    expect(screen.getByRole('menuitem', { name: 'Delete row' })).toBeDefined();
    expect(screen.getByRole('menuitem', { name: 'Delete column' })).toBeDefined();
    expect(screen.getByRole('menuitem', { name: 'Delete table' })).toBeDefined();
  });

  it('F2: deletes all selected rows/columns across Table options, Alt+Shift+T, and handles, while outside hover acts on single cell', async () => {
    let editorRef: Editor | null = null;
    render(
      <TableControlsHarness
        initialDoc={makeTableDoc(3, 3, true)}
        onReady={ed => {
          editorRef = ed;
        }}
      />
    );

    await waitFor(() => expect(editorRef).not.toBeNull());
    const editor = editorRef!;

    const selectCells = async (r1: number, c1: number, r2: number, c2: number) => {
      await act(async () => {
        // Flush any pending post-menu focus rAF before blurring so happy-dom does not clobber CellSelection.
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        editor.view.dom.blur();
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
      });
    };

    // 1. Multi-cell selection + Alt+Shift+T -> Delete row deletes both selected rows
    await selectCells(0, 0, 1, 1);
    await act(async () => {
      editor.view.dom.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'T',
          altKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true
        })
      );
    });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete row' }));
    expect(getCellTexts(editor)).toEqual([['R2C0', 'R2C1', 'R2C2']]);

    await act(async () => {
      editor.commands.undo();
    });
    expect(getCellTexts(editor)).toHaveLength(3);

    // 2. Multi-cell selection + hover cell outside selection (2, 2) + Table options (...) -> still acts on selection
    await selectCells(0, 0, 1, 1);
    const cell22 = editor.view.nodeDOM(posInsideCell(editor, 2, 2) - 2) as HTMLElement;
    fireEvent.mouseMove(cell22);
    fireEvent.click(await screen.findByTestId('notebook-table-menu-btn'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete column' }));
    expect(getCellTexts(editor)).toEqual([['R0C2'], ['R1C2'], ['R2C2']]);

    await act(async () => {
      editor.commands.undo();
    });

    // 3. Multi-cell selection + hover cell outside selection (2, 2) + Row options -> deletes only row 2
    await selectCells(0, 0, 1, 1);
    const outsideCell = editor.view.nodeDOM(posInsideCell(editor, 2, 2) - 2) as HTMLElement;
    fireEvent.mouseMove(outsideCell);
    fireEvent.click(await screen.findByTestId('notebook-table-row-handle'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete row' }));
    expect(getCellTexts(editor)).toEqual([
      ['R0C0', 'R0C1', 'R0C2'],
      ['R1C0', 'R1C1', 'R1C2']
    ]);

    // 4. All-cells selection + Row options -> Delete row removes entire table cleanly
    await selectCells(0, 0, 1, 2);
    const insideCell = editor.view.nodeDOM(posInsideCell(editor, 0, 0) - 2) as HTMLElement;
    fireEvent.mouseMove(insideCell);
    fireEvent.click(await screen.findByTestId('notebook-table-row-handle'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete row' }));
    expect(editor.state.doc.firstChild?.type.name).toBe('paragraph');
  });

  it('F1 & F3: isolates rapid UI table actions and keeps row 0 header on 1x1 insert column right + insert row below', async () => {
    let editorRef: Editor | null = null;
    render(
      <TableControlsHarness
        initialDoc={makeTableDoc(1, 1, true)}
        onReady={ed => {
          editorRef = ed;
        }}
      />
    );

    await waitFor(() => expect(editorRef).not.toBeNull());
    const editor = editorRef!;

    await act(async () => {
      editor.commands.setTextSelection(posInsideCell(editor, 0, 0));
    });

    // Rapid edge "+" col and "+" row on 1x1 header table
    fireEvent.click(await screen.findByTestId('notebook-table-add-col'));
    fireEvent.click(await screen.findByTestId('notebook-table-add-row'));

    const table = editor.state.doc.firstChild!;
    expect(table.child(0).child(0).type.name).toBe('tableHeader');
    expect(table.child(0).child(1).type.name).toBe('tableHeader');
    expect(table.child(1).child(0).type.name).toBe('tableCell');
    expect(table.child(1).child(1).type.name).toBe('tableCell');

    // Single undo reverts ONLY the row insert, keeping both header columns
    await act(async () => {
      editor.commands.undo();
    });
    expect(editor.state.doc.firstChild?.childCount).toBe(1);
    expect(editor.state.doc.firstChild?.child(0).childCount).toBe(2);

    // Second undo reverts the column insert back to 1x1
    await act(async () => {
      editor.commands.undo();
    });
    expect(editor.state.doc.firstChild?.childCount).toBe(1);
    expect(editor.state.doc.firstChild?.child(0).childCount).toBe(1);
  });
});
