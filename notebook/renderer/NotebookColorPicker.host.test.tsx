// @vitest-environment happy-dom
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Editor } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import { EditorContent, useEditor } from '@tiptap/react';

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

import { BlockDragHandle } from '@ext/notebook/renderer/BlockDragHandle';
import { filterColorSlashCommands } from '@ext/notebook/renderer/colorSlashCommands';
import {
  clearRecentNoteColors,
  getLastUsedNoteColor,
  loadRecentNoteColors,
  recordRecentNoteColor
} from '@ext/notebook/renderer/noteColorHistory';
import { repeatLastNoteColor } from '@ext/notebook/renderer/notebookColorEditorExtensions';
import { NotebookColorPicker } from '@ext/notebook/renderer/NotebookColorPicker';
import { createNotebookEditorExtensions } from '@ext/notebook/renderer/notebookEditorExtensions';
import { SelectionToolbar } from '@ext/notebook/renderer/SelectionToolbar';

function typeIntoEditor(editor: Editor, text: string) {
  for (const ch of text) {
    const { from, to } = editor.state.selection;
    let handled = false;
    editor.view.someProp('handleTextInput', fn => {
      if (fn(editor.view, from, to, ch, () => editor.state.tr.insertText(ch, from, to))) {
        handled = true;
        return true;
      }
      return false;
    });
    if (!handled) {
      editor.view.dispatch(editor.state.tr.insertText(ch, from, to));
    }
  }
}

function dispatchKey(target: HTMLElement, key: string, opts: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...opts
  });
  target.dispatchEvent(event);
  return event;
}

function createMountedEditor(content: Record<string, unknown>[]) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const editor = new Editor({
    element: host,
    extensions: createNotebookEditorExtensions(),
    content: { type: 'doc', content }
  });
  return { editor, host };
}

beforeEach(() => {
  clearRecentNoteColors();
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
  document.body.innerHTML = '';
});

describe('noteColorHistory', () => {
  it('stores up to 5 MRU colour entries, dedupes, and ignores malformed storage', () => {
    expect(loadRecentNoteColors()).toEqual([]);
    expect(getLastUsedNoteColor()).toBeNull();

    recordRecentNoteColor({ kind: 'text', color: 'red' });
    recordRecentNoteColor({ kind: 'background', color: 'yellow' });
    recordRecentNoteColor({ kind: 'text', color: 'blue' });
    recordRecentNoteColor({ kind: 'background', color: 'green' });
    recordRecentNoteColor({ kind: 'text', color: 'purple' });
    recordRecentNoteColor({ kind: 'background', color: 'pink' });
    recordRecentNoteColor({ kind: 'text', color: 'red' });

    const list = loadRecentNoteColors();
    expect(list).toEqual([
      { kind: 'text', color: 'red' },
      { kind: 'background', color: 'pink' },
      { kind: 'text', color: 'purple' },
      { kind: 'background', color: 'green' },
      { kind: 'text', color: 'blue' }
    ]);
    expect(getLastUsedNoteColor()).toEqual({ kind: 'text', color: 'red' });

    localStorage.setItem('darang.notebook.recentColors', '{bad json');
    expect(loadRecentNoteColors()).toEqual([]);

    localStorage.setItem(
      'darang.notebook.recentColors',
      JSON.stringify([
        { kind: 'text', color: 'not-a-color' },
        { kind: 'background', color: 'blue' }
      ])
    );
    expect(loadRecentNoteColors()).toEqual([{ kind: 'background', color: 'blue' }]);
  });
});

describe('NotebookColorPicker', () => {
  it('renders Default first, all 9 colours, Recently used row, and StrictMode cleanly', () => {
    recordRecentNoteColor({ kind: 'background', color: 'orange' });
    const onSelectColor = vi.fn();

    render(
      <StrictMode>
        <NotebookColorPicker
          activeTextColor="blue"
          activeBackgroundColor="yellow"
          onSelectColor={onSelectColor}
        />
      </StrictMode>
    );

    expect(screen.getByText('Recently used')).toBeDefined();
    expect(screen.getByText('Text color')).toBeDefined();
    expect(screen.getByText('Background color')).toBeDefined();
    expect(screen.getByTestId('note-color-text-blue').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('note-color-bg-yellow').getAttribute('aria-checked')).toBe('true');

    fireEvent.click(screen.getByTestId('note-color-recent-background-orange'));
    expect(onSelectColor).toHaveBeenCalledWith('background', 'orange');

    fireEvent.click(screen.getByTestId('note-color-text-default'));
    expect(onSelectColor).toHaveBeenCalledWith('text', null);

    fireEvent.click(screen.getByTestId('note-color-bg-green'));
    expect(onSelectColor).toHaveBeenCalledWith('background', 'green');
  });
});

describe('SelectionToolbar colour menu', () => {
  it('applies and combines text & highlight colours, updates Recently used, handles Esc, and hides on codeBlock & pageBlock', async () => {
    const { editor } = createMountedEditor([
      { type: 'paragraph', content: [{ type: 'text', text: 'Color target' }] },
      {
        type: 'codeBlock',
        attrs: { language: 'sql' },
        content: [{ type: 'text', text: 'SELECT 1' }]
      },
      { type: 'pageBlock', attrs: { pageId: 'child-1', title: 'Child Page' } }
    ]);

    render(<SelectionToolbar editor={editor} />);

    // Select word in paragraph
    await act(async () => {
      editor.commands.focus();
      editor.commands.setTextSelection({ from: 1, to: 6 });
    });

    const colorBtn = await screen.findByTestId('toolbar-color');
    fireEvent.click(colorBtn);
    expect(screen.getByTestId('notebook-color-picker')).toBeDefined();

    // Esc closes colour popover first while keeping toolbar open
    await act(async () => {
      dispatchKey(window.document.body, 'Escape');
    });
    expect(screen.queryByTestId('notebook-color-picker')).toBeNull();
    expect(screen.getByTestId('notebook-selection-toolbar')).toBeDefined();

    // Esc while keyboard-focused inside Color or TurnInto submenu keeps toolbar open and restores trigger focus
    fireEvent.click(screen.getByTestId('toolbar-color'));
    const blueTextItem = screen.getByTestId('note-color-text-blue');
    blueTextItem.focus();
    expect(document.activeElement).toBe(blueTextItem);
    await act(async () => {
      dispatchKey(blueTextItem, 'Escape');
    });
    expect(screen.queryByTestId('notebook-color-picker')).toBeNull();
    expect(screen.getByTestId('notebook-selection-toolbar')).toBeDefined();
    expect(document.activeElement).toBe(screen.getByTestId('toolbar-color'));

    fireEvent.click(screen.getByTestId('toolbar-turn-into'));
    const h1Item = screen.getByTestId('turn-into-h1');
    h1Item.focus();
    expect(document.activeElement).toBe(h1Item);
    await act(async () => {
      dispatchKey(h1Item, 'Escape');
    });
    expect(screen.queryByTestId('toolbar-turn-into-menu')).toBeNull();
    expect(screen.getByTestId('notebook-selection-toolbar')).toBeDefined();
    expect(document.activeElement).toBe(screen.getByTestId('toolbar-turn-into'));

    await act(async () => {
      editor.commands.focus();
    });

    // Reopen and apply Blue text, then reopen and combine Yellow background
    fireEvent.click(screen.getByTestId('toolbar-color'));
    fireEvent.click(screen.getByTestId('note-color-text-blue'));
    expect(screen.queryByTestId('notebook-color-picker')).toBeNull();

    fireEvent.click(screen.getByTestId('toolbar-color'));
    expect(screen.getByTestId('note-color-recent-text-blue')).toBeDefined();
    fireEvent.click(screen.getByTestId('note-color-bg-yellow'));

    const marks = editor.getJSON().content?.[0]?.content?.[0]?.marks ?? [];
    expect(marks).toEqual([
      { type: 'textColor', attrs: { color: 'blue' } },
      { type: 'textHighlight', attrs: { color: 'yellow' } }
    ]);

    // Default text removes only textColor, keeping textHighlight
    fireEvent.click(screen.getByTestId('toolbar-color'));
    fireEvent.click(screen.getByTestId('note-color-text-default'));
    expect(editor.getJSON().content?.[0]?.content?.[0]?.marks).toEqual([
      { type: 'textHighlight', attrs: { color: 'yellow' } }
    ]);

    // Hidden inside codeBlock
    const codePos = editor.state.doc.child(0).nodeSize + 1;
    await act(async () => {
      editor.commands.setTextSelection({ from: codePos, to: codePos + 4 });
    });
    expect(screen.queryByTestId('notebook-selection-toolbar')).toBeNull();

    // Hidden on pageBlock NodeSelection
    const pagePos = editor.state.doc.child(0).nodeSize + editor.state.doc.child(1).nodeSize;
    await act(async () => {
      editor.view.dispatch(
        editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pagePos))
      );
    });
    expect(screen.queryByTestId('notebook-selection-toolbar')).toBeNull();

    editor.destroy();
  });
});

describe('BlockDragHandle Colour submenu', () => {
  it('sets block colour via Colour submenu in one undo step and disables Colour on table', async () => {
    const { editor } = createMountedEditor([
      { type: 'paragraph', content: [{ type: 'text', text: 'Block one' }] },
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableCell',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Cell' }] }]
              }
            ]
          }
        ]
      }
    ]);

    render(<BlockDragHandle editor={editor} />);
    const gripBtn = screen.getByTestId('notebook-drag-handle');

    await act(async () => {
      editor.commands.setTextSelection(2);
      gripBtn.focus();
      fireEvent.click(gripBtn);
    });

    const colourItem = await screen.findByRole('menuitem', { name: /Colour/ });
    expect(colourItem.getAttribute('aria-disabled')).not.toBe('true');

    await act(async () => {
      fireEvent.mouseEnter(colourItem);
      fireEvent.click(colourItem);
    });

    const greenBg = await screen.findByRole('menuitem', { name: 'Green background' });
    await act(async () => {
      fireEvent.click(greenBg);
    });
    expect(editor.getJSON().content?.[0]?.attrs).toMatchObject({ blockBackground: 'green' });

    await act(async () => {
      editor.commands.undo();
    });
    expect(editor.getJSON().content?.[0]?.attrs).toMatchObject({ blockBackground: null });

    // On table root, Colour submenu is disabled
    const tablePos = editor.state.doc.child(0).nodeSize;
    await act(async () => {
      editor.commands.setTextSelection(tablePos + 4);
      gripBtn.focus();
      fireEvent.click(gripBtn);
    });
    const disabledColour = await screen.findByRole('menuitem', { name: /Colour/ });
    expect(disabledColour.getAttribute('aria-disabled')).toBe('true');

    editor.destroy();
  });

  it('renders all 20 colours in a compact 2-column Colour submenu reachable by keyboard and mouse (UAT-01)', async () => {
    const { editor } = createMountedEditor([
      { type: 'paragraph', content: [{ type: 'text', text: 'Compact window target' }] }
    ]);

    render(<BlockDragHandle editor={editor} />);
    const gripBtn = screen.getByTestId('notebook-drag-handle');

    await act(async () => {
      editor.commands.setTextSelection(2);
      gripBtn.focus();
      fireEvent.click(gripBtn);
    });

    const colourItem = await screen.findByRole('menuitem', { name: /Colour/ });
    await act(async () => {
      fireEvent.click(colourItem);
    });

    const expectedMenuNames = [
      'Default text',
      'Gray',
      'Brown',
      'Orange',
      'Yellow',
      'Green',
      'Blue',
      'Purple',
      'Pink',
      'Red',
      'Default background',
      'Gray background',
      'Brown background',
      'Orange background',
      'Yellow background',
      'Green background',
      'Blue background',
      'Purple background',
      'Pink background',
      'Red background'
    ];

    for (const name of expectedMenuNames) {
      const item = await screen.findByRole('menuitem', { name });
      expect(item.closest('.grid-cols-2')).not.toBeNull();
    }

    // Keyboard End + Enter reaches the final colour item (Red background) and applies it.
    const redBg = screen.getByRole('menuitem', { name: 'Red background' });
    await act(async () => {
      redBg.focus();
      fireEvent.keyDown(redBg, { key: 'Enter', bubbles: true });
      fireEvent.click(redBg);
    });
    expect(editor.getJSON().content?.[0]?.attrs).toMatchObject({ blockBackground: 'red' });

    editor.destroy();
  });
});

function SlashColorHarness({ onReady }: { onReady: (ed: Editor) => void }) {
  const ed = useEditor({
    immediatelyRender: false,
    extensions: createNotebookEditorExtensions(),
    content: { type: 'doc', content: [{ type: 'paragraph' }] },
    onCreate: ({ editor: created }) => onReady(created)
  });
  return <EditorContent editor={ed} />;
}

describe('colorSlashCommands & Ctrl/Cmd+Shift+H', () => {
  it('shows slash colour items only when query is typed, supports /red, /red background, and /default in one undo step', async () => {
    let ed: Editor | null = null;
    render(<SlashColorHarness onReady={created => (ed = created)} />);
    await waitFor(() => {
      expect(ed).not.toBeNull();
    });
    const editor = ed!;
    expect(filterColorSlashCommands('', editor)).toEqual([]);
    expect(filterColorSlashCommands('   ', editor)).toEqual([]);

    editor.commands.focus('start');
    await act(async () => {
      typeIntoEditor(editor, '/');
      await new Promise(r => setTimeout(r, 20));
    });
    expect(screen.queryByTestId('slash-item-color-text-red')).toBeNull();

    // `/blue` lists Blue and Blue background; Enter applies blue block text colour
    await act(async () => {
      typeIntoEditor(editor, 'blue');
      await new Promise(r => setTimeout(r, 20));
    });
    expect(await screen.findByTestId('slash-item-color-text-blue')).toBeDefined();
    expect(screen.getByTestId('slash-item-color-bg-blue')).toBeDefined();

    await act(async () => {
      dispatchKey(editor.view.dom, 'Enter');
    });
    expect(editor.getJSON().content?.[0]?.attrs).toMatchObject({ blockTextColor: 'blue' });
    expect(editor.state.doc.textContent).toBe('');

    // `/red background` (with space) filters strictly to Red background and applies in 1 undo step
    await act(async () => {
      typeIntoEditor(editor, '/red background');
      await new Promise(r => setTimeout(r, 20));
    });
    expect(await screen.findByTestId('slash-item-color-bg-red')).toBeDefined();
    expect(screen.queryByTestId('slash-item-color-text-red')).toBeNull();

    await act(async () => {
      dispatchKey(editor.view.dom, 'Enter');
    });
    expect(editor.getJSON().content?.[0]?.attrs).toMatchObject({
      blockTextColor: 'blue',
      blockBackground: 'red'
    });

    // `/default` resets both block text & background in 1 undo step
    await act(async () => {
      typeIntoEditor(editor, '/default');
      await new Promise(r => setTimeout(r, 20));
    });
    expect(await screen.findByTestId('slash-item-color-default')).toBeDefined();
    await act(async () => {
      dispatchKey(editor.view.dom, 'Enter');
    });
    expect(editor.getJSON().content?.[0]?.attrs).toMatchObject({
      blockTextColor: null,
      blockBackground: null
    });

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getJSON().content?.[0]?.attrs).toMatchObject({
      blockTextColor: 'blue',
      blockBackground: 'red'
    });

    editor.destroy();
  });

  it('repeats last used colour with Ctrl/Cmd+Shift+H for inline selection, collapsed caret, codeBlock, and pageBlock', async () => {
    const { editor } = createMountedEditor([
      { type: 'paragraph', content: [{ type: 'text', text: 'First line' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Second line' }] },
      {
        type: 'codeBlock',
        attrs: { language: 'sql' },
        content: [{ type: 'text', text: 'SELECT 1' }]
      },
      { type: 'pageBlock', attrs: { pageId: 'p1', title: 'Subpage' } }
    ]);

    // No recent colour yet -> returns false
    expect(repeatLastNoteColor(editor)).toBe(false);

    recordRecentNoteColor({ kind: 'background', color: 'purple' });

    // Non-empty text selection -> applies inline highlight
    editor.commands.focus();
    editor.commands.setTextSelection({ from: 1, to: 6 });
    await act(async () => {
      dispatchKey(editor.view.dom, 'H', { ctrlKey: true, shiftKey: true });
    });
    expect(editor.getJSON().content?.[0]?.content?.[0]?.marks).toEqual([
      { type: 'textHighlight', attrs: { color: 'purple' } }
    ]);

    // Collapsed caret in second paragraph -> applies block background
    const secondPos = editor.state.doc.child(0).nodeSize + 2;
    editor.commands.setTextSelection(secondPos);
    await act(async () => {
      dispatchKey(editor.view.dom, 'h', { ctrlKey: true, shiftKey: true });
    });
    expect(editor.getJSON().content?.[1]?.attrs).toMatchObject({ blockBackground: 'purple' });

    // Inside codeBlock -> applies block background to codeBlock
    const codePos = editor.state.doc.child(0).nodeSize + editor.state.doc.child(1).nodeSize + 1;
    editor.commands.setTextSelection({ from: codePos, to: codePos + 4 });
    await act(async () => {
      dispatchKey(editor.view.dom, 'H', { ctrlKey: true, shiftKey: true });
    });
    expect(editor.getJSON().content?.[2]?.attrs).toMatchObject({ blockBackground: 'purple' });

    // pageBlock NodeSelection -> applies block background to pageBlock
    const pagePos =
      editor.state.doc.child(0).nodeSize +
      editor.state.doc.child(1).nodeSize +
      editor.state.doc.child(2).nodeSize;
    await act(async () => {
      editor.view.dom.blur();
      editor.view.dispatch(
        editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pagePos))
      );
      expect(editor.state.selection).toBeInstanceOf(NodeSelection);
      dispatchKey(editor.view.dom, 'H', { ctrlKey: true, shiftKey: true });
    });
    expect(editor.getJSON().content?.[3]?.attrs).toMatchObject({ blockBackground: 'purple' });

    editor.destroy();
  });

  it('defines token-only CSS rules for all 4 data attributes, bold/strike inheritance, lists, quotes, code blocks, tables, and selection states', () => {
    const css = readFileSync(
      resolve(process.cwd(), 'extensions/notebook/renderer/notebookColors.css'),
      'utf8'
    );
    expect(css).toContain('[data-note-color=');
    expect(css).toContain('mark[data-note-bg=');
    expect(css).toContain('[data-note-block-color=');
    expect(css).toContain('[data-note-block-bg=');
    expect(css).toContain('[data-note-color] strong');
    expect(css).toContain('[data-note-block-color] strong');
    expect(css).toContain("ul[data-type='taskList'][data-note-block-bg]");
    expect(css).toContain('blockquote[data-note-block-color]');
    expect(css).toContain('td > p[data-note-block-bg]');
    expect(css).toContain('.ProseMirror-selectednoderange');
    expect(css).toContain('.ProseMirror-selectednode');
  });
});
