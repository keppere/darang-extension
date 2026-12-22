// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { sleep } from '@shared/utils/async';
import { Editor } from '@tiptap/core';
import { Slice } from '@tiptap/pm/model';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import { EditorContent, useEditor } from '@tiptap/react';

const { scheduleAutosaveMock, flushAutosaveMock, openExternalMock, suppressedTabs } = vi.hoisted(
  () => ({
    scheduleAutosaveMock: vi.fn(),
    flushAutosaveMock: vi.fn().mockResolvedValue(undefined),
    openExternalMock: vi.fn().mockResolvedValue(undefined),
    suppressedTabs: new Set<string>()
  })
);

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

vi.mock('@ext/notebook/renderer/notebookAutosave', () => ({
  NOTEBOOK_AUTOSAVE_DEBOUNCE_MS: 800,
  NOTEBOOK_AUTOSAVE_MAX_WAIT_MS: 5000,
  scheduleNotebookAutosave: (tabId: string) => scheduleAutosaveMock(tabId),
  flushNotebookAutosave: (tabId: string) => flushAutosaveMock(tabId),
  flushAllNotebookAutosaves: vi.fn().mockResolvedValue(undefined),
  cancelNotebookAutosave: vi.fn(),
  hasPendingNotebookAutosave: vi.fn().mockReturnValue(false),
  isNotebookAutosaveSuppressed: (tabId: string) => suppressedTabs.has(tabId),
  suppressNotebookAutosave: (tabId: string, work: () => void) => {
    suppressedTabs.add(tabId);
    try {
      work();
    } finally {
      suppressedTabs.delete(tabId);
    }
  }
}));

import type * as HostFiles from '@host/renderer/files';
vi.mock('@host/renderer/files', async () => {
  const actual = await vi.importActual<typeof HostFiles>('@host/renderer/files');
  return {
    ...actual,
    openExternalUrl: (url: string) => openExternalMock(url)
  };
});

import { NotebookEditor } from '@ext/notebook/renderer/NotebookEditor';
import { createNotebookEditorExtensions } from '@ext/notebook/renderer/notebookEditorExtensions';
import { parseMarkdownToSlice } from '@ext/notebook/renderer/markdownPaste';
import {
  getNotebookProseMirrorSchema,
  normalizeNotebookLinkInput
} from '@ext/notebook/renderer/notebookSchema';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';
import type { NotebookDocument } from '@ext/notebook/shared/notebookTypes';
import { activateRendererExtensions } from '@host/renderer/lifecycle';

const { RENDERER_EXTENSIONS } = await import('@ext/registry/rendererPackaged');

const { useTabsStore } = await import('@renderer/store/tabs.store');
activateRendererExtensions(RENDERER_EXTENSIONS);

function resetStores() {
  suppressedTabs.clear();
  useNotebookStore.setState({
    notebooks: {},
    savedHashes: {},
    loadErrors: {},
    saveErrors: {},
    editorStates: {}
  });
  useTabsStore.setState({ tabs: [], activeTabId: null });
}

function seedNotebookTab(
  tabId = 'tab-nb-1',
  title = 'Test Note',
  content?: NotebookDocument['doc']
) {
  const now = '2026-11-26T10:00:00.000Z';
  const doc: NotebookDocument = {
    version: 2,
    title,
    doc: content ?? { type: 'doc', content: [{ type: 'paragraph' }] },
    createdAt: now,
    updatedAt: now
  };
  useTabsStore.setState({
    tabs: [
      {
        id: tabId,
        title,
        connectionId: '',
        sql: '',
        isRunning: false,
        isDirty: false,
        extension: { kind: 'notebook', payload: {} },
        pendingEdits: [],
        pendingDeletes: [],
        pendingInserts: []
      }
    ],
    activeTabId: tabId
  });
  useNotebookStore.getState().loadNotebook(tabId, doc);
  return doc;
}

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

beforeEach(() => {
  vi.clearAllMocks();
  resetStores();
  // Ensure Range.getClientRects / getBoundingClientRect exist in happy-dom for TipTap BubbleMenu & Suggestion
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

describe('NotebookEditor — always editable & title/body navigation', () => {
  it('opens directly editable with zero View/Edit buttons and crosses title <-> body cleanly', async () => {
    seedNotebookTab('tab-nav', 'Initial Title');
    render(<NotebookEditor tabId="tab-nav" />);

    const titleInput = screen.getByTestId('notebook-title-input') as HTMLTextAreaElement;
    expect(titleInput.value).toBe('Initial Title');
    expect(screen.queryByRole('button', { name: /view/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /edit/i })).toBeNull();

    const bodyEl = await screen.findByTestId('notebook-editor-body');
    expect(bodyEl.getAttribute('contenteditable')).toBe('true');

    // Enter in title moves focus to body
    titleInput.focus();
    fireEvent.keyDown(titleInput, { key: 'Enter' });
    await waitFor(() => {
      expect(document.activeElement).toBe(bodyEl);
    });

    // Backspace at body start moves focus to title end
    await act(async () => {
      dispatchKey(bodyEl, 'Backspace');
    });
    expect(document.activeElement).toBe(titleInput);
    expect(titleInput.selectionStart).toBe('Initial Title'.length);
    expect(titleInput.selectionEnd).toBe('Initial Title'.length);
  });

  it('moves focus from title to body synchronously on Enter without later stealing Backspace focus back', async () => {
    seedNotebookTab('tab-sync-focus', 'Title');
    render(<NotebookEditor tabId="tab-sync-focus" />);

    const titleInput = screen.getByTestId('notebook-title-input') as HTMLTextAreaElement;
    const bodyEl = await screen.findByTestId('notebook-editor-body');

    titleInput.focus();
    fireEvent.keyDown(titleInput, { key: 'Enter' });
    expect(document.activeElement).toBe(bodyEl);

    await act(async () => {
      dispatchKey(bodyEl, 'Backspace');
    });
    expect(document.activeElement).toBe(titleInput);

    // Wait past requestAnimationFrame to ensure no delayed TipTap focus call steals focus back to body.
    await sleep(40);
    expect(document.activeElement).toBe(titleInput);
  });

  it('uses a wrapping textarea for title, strips newline characters, and keeps keyboard navigation', async () => {
    seedNotebookTab('tab-wrap-title', 'Initial');
    render(<NotebookEditor tabId="tab-wrap-title" />);

    const titleEl = screen.getByTestId('notebook-title-input') as HTMLTextAreaElement;
    const bodyEl = await screen.findByTestId('notebook-editor-body');

    expect(titleEl.tagName).toBe('TEXTAREA');

    // Pasting multi-line text strips newlines so none are stored.
    fireEvent.change(titleEl, { target: { value: 'Line one\nLine two\r\nLine three\n' } });
    expect(useNotebookStore.getState().getDocument('tab-wrap-title')?.title).toBe(
      'Line one Line two Line three'
    );
    expect(useNotebookStore.getState().getDocument('tab-wrap-title')?.title).not.toMatch(/[\r\n]/);

    // ArrowDown at end of title moves focus to body.
    titleEl.focus();
    const len = titleEl.value.length;
    titleEl.setSelectionRange(len, len);
    fireEvent.keyDown(titleEl, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(bodyEl);
  });
});

describe('NotebookEditor — Markdown shortcuts (Plan 3.4)', () => {
  it('transforms block and inline Markdown shortcuts without cursor jumps', () => {
    const createEd = () =>
      new Editor({
        extensions: createNotebookEditorExtensions(),
        content: { type: 'doc', content: [{ type: 'paragraph' }] }
      });

    // Heading: `# `
    const edH1 = createEd();
    typeIntoEditor(edH1, '# Title');
    expect(edH1.getJSON().content?.[0]).toMatchObject({
      type: 'heading',
      attrs: { level: 1 },
      content: [{ type: 'text', text: 'Title' }]
    });
    edH1.destroy();

    // Bullet list: `- `
    const edUl = createEd();
    typeIntoEditor(edUl, '- Bullet item');
    expect(edUl.getJSON().content?.[0].type).toBe('bulletList');
    edUl.destroy();

    // Ordered list: `1. `
    const edOl = createEd();
    typeIntoEditor(edOl, '1. First item');
    expect(edOl.getJSON().content?.[0].type).toBe('orderedList');
    edOl.destroy();

    // Task list: `- [ ] `
    const edTask = createEd();
    typeIntoEditor(edTask, '- [ ] Ship feature');
    expect(edTask.getJSON().content?.[0]).toMatchObject({
      type: 'taskList',
      content: [
        {
          type: 'taskItem',
          attrs: { checked: false }
        }
      ]
    });
    edTask.destroy();

    // Blockquote: `> `
    const edQuote = createEd();
    typeIntoEditor(edQuote, '> Quoted note');
    expect(edQuote.getJSON().content?.[0].type).toBe('blockquote');
    edQuote.destroy();

    // Horizontal rule: `---`
    const edHr = createEd();
    typeIntoEditor(edHr, '---');
    expect(edHr.getJSON().content?.some(n => n.type === 'horizontalRule')).toBe(true);
    edHr.destroy();

    // Code block: ```sql + space/enter
    const edCode = createEd();
    typeIntoEditor(edCode, '```sql ');
    expect(edCode.getJSON().content?.[0]).toMatchObject({
      type: 'codeBlock',
      attrs: { language: 'sql' }
    });
    edCode.destroy();

    // Inline code & bold: `` `x` `` and `**x**`
    const edMarks = createEd();
    typeIntoEditor(edMarks, '`x` and **bold** ');
    const pContent = edMarks.getJSON().content?.[0].content ?? [];
    expect(
      pContent.some(n => 'text' in n && n.text === 'x' && n.marks?.some(m => m.type === 'code'))
    ).toBe(true);
    expect(
      pContent.some(n => 'text' in n && n.text === 'bold' && n.marks?.some(m => m.type === 'bold'))
    ).toBe(true);
    edMarks.destroy();
  });
});

describe('NotebookEditor — Slash menu (/) (Plan 3.4)', () => {
  function SlashTestHarness({ onReady }: { onReady: (ed: Editor) => void }) {
    const ed = useEditor({
      immediatelyRender: false,
      extensions: createNotebookEditorExtensions(),
      content: { type: 'doc', content: [{ type: 'paragraph' }] },
      onCreate: ({ editor: created }) => onReady(created)
    });
    return <EditorContent editor={ed} />;
  }

  it('typing /cod + Enter strips /cod and inserts a codeBlock, and Esc closes cleanly', async () => {
    let ed: Editor | null = null;
    render(<SlashTestHarness onReady={created => (ed = created)} />);

    await waitFor(() => {
      expect(ed).not.toBeNull();
    });
    const editor = ed!;
    editor.commands.focus();

    await act(async () => {
      typeIntoEditor(editor, '/cod');
      await new Promise(r => setTimeout(r, 20));
    });

    const menu = await screen.findByTestId('notebook-slash-menu');
    expect(menu).toBeDefined();
    expect(menu.parentElement?.style.zIndex).toBe('9999');
    expect(screen.getByTestId('slash-item-codeBlock')).toBeDefined();
    expect(screen.queryByTestId('slash-item-h1')).toBeNull();

    await act(async () => {
      dispatchKey(editor.view.dom, 'Enter');
    });

    expect(editor.getJSON().content?.[0]).toMatchObject({ type: 'codeBlock' });
    expect(editor.state.doc.textContent).toBe('');
    expect(screen.queryByTestId('notebook-slash-menu')).toBeNull();

    // Inside codeBlock, `/` must NOT open slash menu
    await act(async () => {
      typeIntoEditor(editor, '/cod');
      await new Promise(r => setTimeout(r, 20));
    });
    expect(screen.queryByTestId('notebook-slash-menu')).toBeNull();

    // Escape closes an open slash menu without inserting
    await act(async () => {
      editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph' }] });
      editor.commands.focus('start');
      typeIntoEditor(editor, '/');
      await new Promise(r => setTimeout(r, 20));
    });
    expect(await screen.findByTestId('notebook-slash-menu')).toBeDefined();
    await act(async () => {
      dispatchKey(editor.view.dom, 'ArrowDown');
      dispatchKey(editor.view.dom, 'ArrowUp');
      dispatchKey(editor.view.dom, 'Escape');
      await new Promise(r => setTimeout(r, 20));
    });
    expect(screen.queryByTestId('notebook-slash-menu')).toBeNull();
  });
});

describe('NotebookEditor — Markdown paste (Plan 3.4)', () => {
  it('parses GFM headings, lists, task lists, tables, code blocks, and images with zero lost text', () => {
    const schema = getNotebookProseMirrorSchema();
    const md = [
      '# Latency Report',
      '',
      '- Bullet one',
      '- [x] Checked task',
      '',
      '```sql',
      'SELECT * FROM events;',
      '```',
      '',
      '| Service | P99 |',
      '| --- | --- |',
      '| api | 42ms |',
      '',
      '![chart](https://example.com/chart.png)'
    ].join('\n');

    const slice = parseMarkdownToSlice(md, schema, false);
    expect(slice).toBeInstanceOf(Slice);
    const types: string[] = [];
    slice.content.forEach(node => {
      types.push(node.type.name);
    });
    expect(types).toEqual(['heading', 'bulletList', 'taskList', 'codeBlock', 'table', 'image']);

    // Check inline single-paragraph paste opens inline
    const inlineSlice = parseMarkdownToSlice('hello **world**', schema, false);
    expect(inlineSlice.openStart).toBe(1);
    expect(inlineSlice.openEnd).toBe(1);

    // Check plain paste splits lines into paragraphs literally
    const plainSlice = parseMarkdownToSlice('# Not Heading\nLine 2', schema, true);
    expect(plainSlice.content.childCount).toBe(2);
    expect(plainSlice.content.firstChild?.type.name).toBe('paragraph');
    expect(plainSlice.content.firstChild?.textContent).toBe('# Not Heading');

    // Task item inline links and marks are preserved without falling back to literal text
    const taskLinkSlice = parseMarkdownToSlice(
      '- [ ] [CheckTaskA](https://example.com/a)\n  - [x] NestedSubtask',
      schema,
      false
    );
    const taskLinkJson = JSON.stringify(taskLinkSlice.content.toJSON());
    expect(taskLinkJson).toContain('"text":"CheckTaskA"');
    expect(taskLinkJson).toContain('https://example.com/a');
    expect(taskLinkJson).toContain('"text":"NestedSubtask"');
  });

  it('handles paste event in live TipTap editor preserving multi-block Markdown', () => {
    const ed = new Editor({
      extensions: createNotebookEditorExtensions(),
      content: { type: 'doc', content: [{ type: 'paragraph' }] }
    });
    ed.commands.focus('start');

    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: {
        types: ['text/plain'],
        getData: (type: string) => (type === 'text/plain' ? '## Pasted\n\n- [ ] Task A' : '')
      }
    });
    ed.view.dom.dispatchEvent(pasteEvent);

    expect(
      ed
        .getJSON()
        .content?.slice(0, 2)
        .map(n => n.type)
    ).toEqual(['heading', 'taskList']);
    expect(ed.state.doc.textContent).toContain('Pasted');
    expect(ed.state.doc.textContent).toContain('Task A');
    ed.destroy();
  });
});

describe('NotebookEditor — Selection toolbar, Links & Tables, DragHandle (Plan 3.4)', () => {
  it('mounts BlockDragHandle with "+" add button and borderless grip, supports keyboard gutter actions with single-step undo and autosave', async () => {
    seedNotebookTab('tab-tb', 'Toolbar Note', {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'First block' }] },
        {
          type: 'codeBlock',
          attrs: { language: 'sql' },
          content: [{ type: 'text', text: 'SELECT 1;' }]
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'Last block' }] }
      ]
    });

    render(<NotebookEditor tabId="tab-tb" />);
    const bodyEl = await screen.findByTestId('notebook-editor-body');
    const addBtn = screen.getByTestId('notebook-block-add');
    const gripBtn = screen.getByTestId('notebook-drag-handle');

    expect(addBtn.tagName).toBe('BUTTON');
    expect(gripBtn.tagName).toBe('BUTTON');

    // Focus gutter "+" button via keyboard (resolves current block if none hovered) and activate it.
    scheduleAutosaveMock.mockClear();
    await act(async () => {
      bodyEl.focus();
      addBtn.focus();
      fireEvent.click(addBtn);
    });

    const slashMenu = await screen.findByTestId('notebook-slash-menu');
    expect(slashMenu).toBeDefined();
    expect(scheduleAutosaveMock).toHaveBeenCalledWith('tab-tb');

    // Undo removes the inserted block + slash in one undo step.
    await act(async () => {
      dispatchKey(bodyEl, 'Escape');
      bodyEl.focus();
      dispatchKey(bodyEl, 'z', { ctrlKey: true });
    });
    expect(useNotebookStore.getState().getDocument('tab-tb')?.doc.content).toHaveLength(3);

    // Click grip (without dragging) opens block menu with Delete, Duplicate, and Turn into.
    await act(async () => {
      gripBtn.focus();
      fireEvent.click(gripBtn);
    });

    expect(await screen.findByRole('menu')).toBeDefined();
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeDefined();
    expect(screen.getByRole('menuitem', { name: 'Duplicate' })).toBeDefined();
    expect(screen.getByRole('menuitem', { name: /Turn into/ })).toBeDefined();

    // Duplicate executes in 1 undo step and schedules autosave.
    scheduleAutosaveMock.mockClear();
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Duplicate' }));
    });
    expect(useNotebookStore.getState().getDocument('tab-tb')?.doc.content).toHaveLength(4);
    expect(scheduleAutosaveMock).toHaveBeenCalledWith('tab-tb');

    await act(async () => {
      bodyEl.focus();
      dispatchKey(bodyEl, 'z', { ctrlKey: true });
    });
    expect(useNotebookStore.getState().getDocument('tab-tb')?.doc.content).toHaveLength(3);
  });

  it('closes stale block menu (or refuses stale target) when a remote update or AI append changes the doc while menu is open', async () => {
    seedNotebookTab('tab-stale', 'Stale Menu Note', {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Original target block' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Second block' }] }
      ]
    });

    render(<NotebookEditor tabId="tab-stale" />);
    await screen.findByTestId('notebook-editor-body');
    const gripBtn = screen.getByTestId('notebook-drag-handle');

    await act(async () => {
      gripBtn.focus();
      fireEvent.click(gripBtn);
    });

    const deleteItem = await screen.findByRole('menuitem', { name: 'Delete' });
    expect(deleteItem).toBeDefined();

    // Remote update inserts a new block at position 0 while the block menu is open.
    act(() => {
      useNotebookStore.getState().replaceNotebookFromRemote('tab-stale', {
        version: 2,
        title: 'Stale Menu Note',
        doc: {
          type: 'doc',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'Remote inserted first' }] },
            { type: 'paragraph', content: [{ type: 'text', text: 'Original target block' }] },
            { type: 'paragraph', content: [{ type: 'text', text: 'Second block' }] }
          ]
        },
        createdAt: '2026-11-26T10:00:00.000Z',
        updatedAt: '2026-11-26T10:05:00.000Z'
      });
    });

    await waitFor(() => {
      expect(screen.queryByRole('menu')).toBeNull();
    });

    // Even if a click reaches the previously rendered Delete item, it must not delete the remote block at pos 0.
    await act(async () => {
      fireEvent.click(deleteItem);
    });

    const texts = (useNotebookStore.getState().getDocument('tab-stale')?.doc.content ?? []).map(n =>
      (n.content ?? []).map(c => c.text ?? '').join('')
    );
    expect(texts).toEqual(['Remote inserted first', 'Original target block', 'Second block']);
  });

  it('toggles Bold, Italic, Strike, Code, Link (rejecting javascript:), Turn-into, and closes on Esc', async () => {
    const { SelectionToolbar } = await import('@ext/notebook/renderer/SelectionToolbar');
    const ed = new Editor({
      element: document.createElement('div'),
      extensions: createNotebookEditorExtensions(),
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Hello world' }] },
          {
            type: 'codeBlock',
            attrs: { language: 'sql' },
            content: [{ type: 'text', text: 'SELECT 1;' }]
          }
        ]
      }
    });
    document.body.appendChild(ed.view.dom.parentElement ?? ed.view.dom);

    render(<SelectionToolbar editor={ed} />);

    // Select "Hello" in paragraph
    await act(async () => {
      ed.commands.focus();
      ed.commands.setTextSelection({ from: 1, to: 6 });
    });

    const toolbar = await screen.findByTestId('notebook-selection-toolbar');
    expect(toolbar).toBeDefined();
    expect(toolbar.closest('[data-notebook-toolbar-host]')?.parentElement).toBe(document.body);
    expect(toolbar.parentElement?.style.zIndex).toBe('9999');

    // Toggle Bold, Italic, Strike (coexist), then Code (excludes formatting marks per ProseMirror schema)
    await act(async () => {
      fireEvent.click(screen.getByTestId('toolbar-bold'));
      fireEvent.click(screen.getByTestId('toolbar-italic'));
      fireEvent.click(screen.getByTestId('toolbar-strike'));
    });
    expect(ed.isActive('bold')).toBe(true);
    expect(ed.isActive('italic')).toBe(true);
    expect(ed.isActive('strike')).toBe(true);

    await act(async () => {
      fireEvent.click(screen.getByTestId('toolbar-code'));
    });
    expect(ed.isActive('code')).toBe(true);

    // Toggle Code off before applying Link (ProseMirror code mark excludes all other marks)
    await act(async () => {
      fireEvent.click(screen.getByTestId('toolbar-code'));
    });
    expect(ed.isActive('code')).toBe(false);

    // Link URL input: reject unsafe scheme, accept https
    await act(async () => {
      fireEvent.click(screen.getByTestId('toolbar-link'));
    });
    const linkInput = screen.getByTestId('toolbar-link-input') as HTMLInputElement;
    fireEvent.change(linkInput, { target: { value: 'javascript:alert(1)' } });
    fireEvent.click(screen.getByTestId('toolbar-link-apply'));
    expect(screen.getByRole('alert').textContent).toContain('http, https, or mailto');
    expect(ed.isActive('link')).toBe(false);

    fireEvent.change(linkInput, { target: { value: 'https://darang.dev' } });
    fireEvent.click(screen.getByTestId('toolbar-link-apply'));
    expect(ed.isActive('link')).toBe(true);
    expect((ed.getAttributes('link') as { href?: string }).href).toBe('https://darang.dev');

    // Turn-into selector -> Heading 1
    await act(async () => {
      fireEvent.click(screen.getByTestId('toolbar-turn-into'));
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('turn-into-h1'));
    });
    expect(ed.isActive('heading', { level: 1 })).toBe(true);

    // Esc closes toolbar cleanly
    await act(async () => {
      dispatchKey(window as unknown as HTMLElement, 'Escape');
    });
    expect(screen.queryByTestId('notebook-selection-toolbar')).toBeNull();

    // Selecting inside codeBlock does NOT show toolbar
    const codePos = ed.state.doc.content.firstChild!.nodeSize + 2;
    await act(async () => {
      ed.commands.setTextSelection({ from: codePos, to: codePos + 6 });
    });
    expect(screen.queryByTestId('notebook-selection-toolbar')).toBeNull();

    ed.destroy();
  });

  it('opens http/https/mailto links only on Ctrl/Cmd+Click, places caret on plain click, and traverses table cells with Tab', () => {
    const ed = new Editor({
      element: document.createElement('div'),
      extensions: createNotebookEditorExtensions({
        onOpenExternalLink: href => openExternalMock(href)
      }),
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'Docs',
                marks: [{ type: 'link', attrs: { href: 'https://example.com/docs' } }]
              }
            ]
          },
          {
            type: 'table',
            content: [
              {
                type: 'tableRow',
                content: [
                  {
                    type: 'tableHeader',
                    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'A' }] }]
                  },
                  {
                    type: 'tableHeader',
                    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'B' }] }]
                  }
                ]
              },
              {
                type: 'tableRow',
                content: [
                  {
                    type: 'tableCell',
                    content: [{ type: 'paragraph', content: [{ type: 'text', text: '1' }] }]
                  },
                  {
                    type: 'tableCell',
                    content: [{ type: 'paragraph', content: [{ type: 'text', text: '2' }] }]
                  }
                ]
              }
            ]
          }
        ]
      }
    });

    const anchor = ed.view.dom.querySelector('a')!;
    expect(anchor).toBeTruthy();

    // Plain click does NOT open external browser
    const plainClick = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(plainClick);
    expect(openExternalMock).not.toHaveBeenCalled();

    // Ctrl+Click / Cmd+Click opens external browser
    const modClick = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      ctrlKey: true
    });
    anchor.dispatchEvent(modClick);
    expect(openExternalMock).toHaveBeenCalledWith('https://example.com/docs');

    // Tab traverses table cells
    const firstCellPos = ed.state.doc.content.firstChild!.nodeSize + 4;
    ed.commands.setTextSelection(firstCellPos);
    const beforePos = ed.state.selection.from;
    const tabHandled = ed.commands.goToNextCell();
    expect(tabHandled).toBe(true);
    expect(ed.state.selection.from).toBeGreaterThan(beforePos);

    ed.destroy();
  });
});

describe('NotebookEditor — Persistence, eviction, external sync, error state & StrictMode', () => {
  it('schedules autosave on edits and flushes on blur, hidden visibility, and eviction unmount while preserving EditorState Undo', async () => {
    seedNotebookTab('tab-persist', 'Note A', {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Start' }] }]
    });

    const { unmount } = render(<NotebookEditor tabId="tab-persist" />);
    const bodyEl = await screen.findByTestId('notebook-editor-body');
    const titleInput = screen.getByTestId('notebook-title-input');

    // Title edit schedules autosave; title blur flushes
    fireEvent.change(titleInput, { target: { value: 'Note B' } });
    expect(useNotebookStore.getState().getDocument('tab-persist')?.title).toBe('Note B');
    expect(scheduleAutosaveMock).toHaveBeenCalledWith('tab-persist');

    fireEvent.blur(titleInput);
    expect(flushAutosaveMock).toHaveBeenCalledWith('tab-persist');

    // Editor blur flushes
    flushAutosaveMock.mockClear();
    fireEvent.blur(bodyEl);
    expect(flushAutosaveMock).toHaveBeenCalledWith('tab-persist');

    // Hidden visibility flushes
    flushAutosaveMock.mockClear();
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(flushAutosaveMock).toHaveBeenCalledWith('tab-persist');
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });

    // Unmount (hot-tab eviction while notebook remains in store) stashes EditorState & flushes
    await act(async () => {
      bodyEl.focus();
      const p = bodyEl.querySelector('p')!;
      const range = document.createRange();
      range.setStart(p.firstChild!, 5);
      range.collapse(true);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    });
    flushAutosaveMock.mockClear();
    unmount();
    expect(flushAutosaveMock).toHaveBeenCalledWith('tab-persist');
    expect(useNotebookStore.getState().editorStates['tab-persist']).toBeDefined();

    // Remount takes EditorState back (with selection/undo preserved)
    const remount = render(<NotebookEditor tabId="tab-persist" />);
    await screen.findByTestId('notebook-editor-body');
    expect(useNotebookStore.getState().editorStates['tab-persist']).toBeUndefined();
    remount.unmount();

    // Tab close removes notebook before unmount -> no stash, no extra flush
    flushAutosaveMock.mockClear();
    const closedRender = render(<NotebookEditor tabId="tab-persist" />);
    await screen.findByTestId('notebook-editor-body');
    useNotebookStore.getState().removeNotebook('tab-persist');
    closedRender.unmount();
    expect(flushAutosaveMock).not.toHaveBeenCalled();
    expect(useNotebookStore.getState().editorStates['tab-persist']).toBeUndefined();
  });

  it('applies external store replacements without undo history, autosave, or feedback loop', async () => {
    seedNotebookTab('tab-sync', 'Sync Note', {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Local initial' }] }]
    });

    render(<NotebookEditor tabId="tab-sync" />);
    const bodyEl = await screen.findByTestId('notebook-editor-body');
    expect(bodyEl.textContent).toContain('Local initial');

    const setDocSpy = vi.spyOn(useNotebookStore.getState(), 'setNotebookDoc');
    scheduleAutosaveMock.mockClear();

    act(() => {
      useNotebookStore.getState().replaceNotebookFromRemote('tab-sync', {
        version: 2,
        title: 'Remote Title',
        doc: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'From remote device' }] }]
        },
        createdAt: '2026-11-26T10:00:00.000Z',
        updatedAt: '2026-11-26T10:05:00.000Z'
      });
    });

    await waitFor(() => {
      expect(bodyEl.textContent).toContain('From remote device');
      expect((screen.getByTestId('notebook-title-input') as HTMLTextAreaElement).value).toBe(
        'Remote Title'
      );
    });

    expect(scheduleAutosaveMock).not.toHaveBeenCalled();
    expect(setDocSpy).not.toHaveBeenCalled();

    // Ctrl+Z (Undo) must NOT revert the remote replacement
    await act(async () => {
      bodyEl.focus();
      dispatchKey(bodyEl, 'z', { ctrlKey: true });
    });
    expect(bodyEl.textContent).toContain('From remote device');

    // AI append also updates editor without autosave/loop
    const { parseNotebookMarkdown } = await import('@ext/notebook/renderer/notebookSchema');
    act(() => {
      useNotebookStore.getState().appendDoc('tab-sync', parseNotebookMarkdown('## AI Section'));
    });
    await waitFor(() => {
      expect(bodyEl.textContent).toContain('AI Section');
    });
    expect(scheduleAutosaveMock).not.toHaveBeenCalled();
    expect(setDocSpy).not.toHaveBeenCalled();
  });

  it('shows read-only error view and never mounts editor or autosaves when loadErrors is set', () => {
    useNotebookStore.getState().setLoadError('tab-err', 'The cloud notebook is corrupt');
    const { unmount } = render(<NotebookEditor tabId="tab-err" />);

    expect(screen.getByTestId('notebook-load-error')).toBeDefined();
    expect(screen.getByText(/The cloud notebook is corrupt/)).toBeDefined();
    expect(screen.queryByTestId('notebook-editor-body')).toBeNull();
    expect(screen.queryByTestId('notebook-title-input')).toBeNull();

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });

    unmount();
    expect(scheduleAutosaveMock).not.toHaveBeenCalled();
    expect(flushAutosaveMock).not.toHaveBeenCalled();
  });

  it('renders cleanly under React StrictMode double-mount', async () => {
    seedNotebookTab('tab-strict', 'Strict Note', {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Strict body' }] }]
    });

    const { unmount } = render(
      <StrictMode>
        <NotebookEditor tabId="tab-strict" />
      </StrictMode>
    );

    const bodyEl = await screen.findByTestId('notebook-editor-body');
    expect(bodyEl.textContent).toContain('Strict body');
    expect(useNotebookStore.getState().editorStates['tab-strict']).toBeUndefined();

    unmount();
  });
});

describe('NotebookEditor — UAT writing-experience fixes (A-01..A-15)', () => {
  it('A-01: Tab indents/outdents in codeBlock, never ejects caret from normal blocks, keeps list/table Tab, and reaches gutter via Escape then Tab', async () => {
    seedNotebookTab('tab-a01', 'Tab Note', {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Normal paragraph' }] },
        {
          type: 'codeBlock',
          attrs: { language: 'js' },
          content: [{ type: 'text', text: 'const a = 1;' }]
        },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Item 1' }] }]
            },
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Item 2' }] }]
            }
          ]
        }
      ]
    });

    render(<NotebookEditor tabId="tab-a01" />);
    const bodyEl = await screen.findByTestId('notebook-editor-body');
    const editor = (bodyEl as unknown as { editor: Editor }).editor;
    const addBtn = screen.getByTestId('notebook-block-add');

    // 1. Tab in normal paragraph must NOT eject focus to addBtn.
    await act(async () => {
      bodyEl.focus();
      editor.commands.setTextSelection(3);
      dispatchKey(bodyEl, 'Tab');
    });
    expect(document.activeElement).toBe(bodyEl);
    expect(document.activeElement).not.toBe(addBtn);

    // 2. Tab in codeBlock inserts indentation; Shift+Tab outdents.
    const codePos = editor.state.doc.child(0).nodeSize + 1;
    await act(async () => {
      editor.commands.setTextSelection(codePos);
      dispatchKey(bodyEl, 'Tab');
    });
    const codeTextAfterTab = editor.state.doc.child(1).textContent;
    expect(codeTextAfterTab).toMatch(/^( {2,4}|\t)const a = 1;$/);
    expect(document.activeElement).toBe(bodyEl);

    await act(async () => {
      dispatchKey(bodyEl, 'Tab', { shiftKey: true });
    });
    expect(editor.state.doc.child(1).textContent).toBe('const a = 1;');
    expect(document.activeElement).toBe(bodyEl);

    // 3. Lists keep their Tab sink/lift behaviour.
    const secondItemPos =
      editor.state.doc.child(0).nodeSize +
      editor.state.doc.child(1).nodeSize +
      editor.state.doc.child(2).firstChild!.nodeSize +
      3;
    await act(async () => {
      editor.commands.setTextSelection(secondItemPos);
      dispatchKey(bodyEl, 'Tab');
    });
    expect(editor.state.doc.child(2).childCount).toBe(1);

    // 4. Escape moves focus to the gutter container so keyboard users can Tab to "+" / grip and leave.
    await act(async () => {
      dispatchKey(bodyEl, 'Escape');
    });
    expect(document.activeElement).not.toBe(bodyEl);
    expect(document.activeElement?.className).toContain('notebook-block-gutter');
  });

  it('A-02: ArrowUp in slash menu on the first block navigates menu items instead of jumping to title', async () => {
    seedNotebookTab('tab-a02', 'Slash Top Note', {
      type: 'doc',
      content: [{ type: 'paragraph' }]
    });

    render(<NotebookEditor tabId="tab-a02" />);
    const bodyEl = await screen.findByTestId('notebook-editor-body');
    const titleInput = screen.getByTestId('notebook-title-input');
    const editor = (bodyEl as unknown as { editor: Editor }).editor;

    await act(async () => {
      bodyEl.focus();
      editor.commands.setTextSelection(1);
      typeIntoEditor(editor, '/');
      await sleep(20);
    });

    expect(await screen.findByTestId('notebook-slash-menu')).toBeDefined();

    await act(async () => {
      dispatchKey(bodyEl, 'ArrowDown');
      dispatchKey(bodyEl, 'ArrowUp');
      await sleep(20);
    });

    expect(document.activeElement).toBe(bodyEl);
    expect(document.activeElement).not.toBe(titleInput);
    expect(screen.getByTestId('notebook-slash-menu')).toBeDefined();
    expect(screen.getByTestId('slash-item-text').getAttribute('aria-selected')).toBe('true');
  });

  it('A-03: Block menu Delete and Duplicate return focus to the editor body instead of gripBtn', async () => {
    seedNotebookTab('tab-a03', 'Focus Return Note', {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'First block' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Second block' }] }
      ]
    });

    render(<NotebookEditor tabId="tab-a03" />);
    const bodyEl = await screen.findByTestId('notebook-editor-body');
    const gripBtn = screen.getByTestId('notebook-drag-handle');

    await act(async () => {
      gripBtn.focus();
      fireEvent.click(gripBtn);
    });
    const dupItem = await screen.findByRole('menuitem', { name: 'Duplicate' });
    await act(async () => {
      fireEvent.click(dupItem);
      await sleep(40);
    });

    expect(document.activeElement).toBe(bodyEl);
    expect(document.activeElement).not.toBe(gripBtn);

    await act(async () => {
      gripBtn.focus();
      fireEvent.click(gripBtn);
    });
    const delItem = await screen.findByRole('menuitem', { name: 'Delete' });
    await act(async () => {
      fireEvent.click(delItem);
      await sleep(40);
    });

    expect(document.activeElement).toBe(bodyEl);
    expect(document.activeElement).not.toBe(gripBtn);
  });

  it('A-04: SelectionToolbar constrains width to scroller pane and allows wrapping at narrow widths', async () => {
    const { SelectionToolbar } = await import('@ext/notebook/renderer/SelectionToolbar');
    const ed = new Editor({
      element: document.createElement('div'),
      extensions: createNotebookEditorExtensions(),
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Narrow test word' }] }]
      }
    });
    document.body.appendChild(ed.view.dom.parentElement ?? ed.view.dom);

    const scroller = document.createElement('div');
    Object.defineProperty(scroller, 'clientWidth', { value: 200, configurable: true });
    document.body.appendChild(scroller);

    render(<SelectionToolbar editor={ed} scrollerEl={scroller} />);

    await act(async () => {
      ed.commands.focus();
      ed.commands.setTextSelection({ from: 1, to: 7 });
    });

    const toolbar = await screen.findByTestId('notebook-selection-toolbar');
    expect(toolbar.style.maxWidth).toContain('184px');
    const buttonRow = toolbar.firstElementChild as HTMLElement;
    expect(buttonRow.className).toContain('flex-wrap');

    scroller.remove();
    ed.destroy();
  });

  it('A-05: Backspace at position 0 of a heading unwraps to paragraph first, then moves to title', async () => {
    seedNotebookTab('tab-a05', 'Heading Boundary', {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Alpha' }] }
      ]
    });

    render(<NotebookEditor tabId="tab-a05" />);
    const bodyEl = await screen.findByTestId('notebook-editor-body');
    const titleInput = screen.getByTestId('notebook-title-input') as HTMLTextAreaElement;
    const editor = (bodyEl as unknown as { editor: Editor }).editor;

    await act(async () => {
      bodyEl.focus();
      editor.commands.setTextSelection(1);
      dispatchKey(bodyEl, 'Backspace');
    });

    expect(editor.getJSON().content?.[0]).toMatchObject({
      type: 'paragraph',
      content: [{ type: 'text', text: 'Alpha' }]
    });
    expect(document.activeElement).toBe(bodyEl);

    await act(async () => {
      dispatchKey(bodyEl, 'Backspace');
    });

    expect(document.activeElement).toBe(titleInput);
    expect(titleInput.selectionStart).toBe('Heading Boundary'.length);
  });

  it('A-06: Block menu disables Turn into on non-convertible blocks like table', async () => {
    seedNotebookTab('tab-a06', 'Table Menu Note', {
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
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Col' }] }]
                }
              ]
            }
          ]
        }
      ]
    });

    render(<NotebookEditor tabId="tab-a06" />);
    await screen.findByTestId('notebook-editor-body');
    const gripBtn = screen.getByTestId('notebook-drag-handle');

    await act(async () => {
      gripBtn.focus();
      fireEvent.click(gripBtn);
    });

    const turnInto = await screen.findByRole('menuitem', { name: /Turn into/ });
    expect(turnInto.getAttribute('aria-disabled')).toBe('true');

    await act(async () => {
      fireEvent.mouseEnter(turnInto);
      fireEvent.click(turnInto);
    });
    expect(screen.queryByRole('menuitem', { name: 'Heading 1' })).toBeNull();
  });

  it('A-09 & A-10 & A-12 & A-15: supports Ctrl+Shift+S/X, Ctrl+K, H4-H6 toolbar labels, bare-domain https normalization, and hides toolbar on whitespace-only selection', async () => {
    const { SelectionToolbar } = await import('@ext/notebook/renderer/SelectionToolbar');
    const ed = new Editor({
      element: document.createElement('div'),
      extensions: createNotebookEditorExtensions(),
      content: {
        type: 'doc',
        content: [
          {
            type: 'heading',
            attrs: { level: 4 },
            content: [{ type: 'text', text: 'Heading Four' }]
          },
          {
            type: 'heading',
            attrs: { level: 5 },
            content: [{ type: 'text', text: 'Heading Five' }]
          },
          {
            type: 'heading',
            attrs: { level: 6 },
            content: [{ type: 'text', text: 'Heading Six' }]
          },
          { type: 'paragraph', content: [{ type: 'text', text: 'hello world' }] }
        ]
      }
    });
    document.body.appendChild(ed.view.dom.parentElement ?? ed.view.dom);

    render(<SelectionToolbar editor={ed} />);

    // A-10: H4, H5, H6 labels in SelectionToolbar
    await act(async () => {
      ed.commands.focus();
      ed.commands.setTextSelection({ from: 1, to: 8 });
    });
    expect((await screen.findByTestId('toolbar-turn-into')).textContent).toContain('H4');

    const h5Start = ed.state.doc.child(0).nodeSize + 1;
    await act(async () => {
      ed.commands.setTextSelection({ from: h5Start, to: h5Start + 7 });
    });
    expect(screen.getByTestId('toolbar-turn-into').textContent).toContain('H5');

    const h6Start = h5Start + ed.state.doc.child(1).nodeSize;
    await act(async () => {
      ed.commands.setTextSelection({ from: h6Start, to: h6Start + 7 });
    });
    expect(screen.getByTestId('toolbar-turn-into').textContent).toContain('H6');

    // A-15: selecting only a space hides the toolbar
    const pStart = h6Start + ed.state.doc.child(2).nodeSize;
    await act(async () => {
      ed.commands.setTextSelection({ from: pStart + 5, to: pStart + 6 });
    });
    expect(screen.queryByTestId('notebook-selection-toolbar')).toBeNull();

    // A-09: Ctrl+Shift+S and Ctrl+Shift+X toggle Strike
    await act(async () => {
      ed.commands.setTextSelection({ from: pStart, to: pStart + 5 });
    });
    expect(await screen.findByTestId('notebook-selection-toolbar')).toBeDefined();

    await act(async () => {
      dispatchKey(ed.view.dom, 'S', { ctrlKey: true, shiftKey: true });
    });
    expect(ed.isActive('strike')).toBe(true);

    await act(async () => {
      dispatchKey(ed.view.dom, 'X', { ctrlKey: true, shiftKey: true });
    });
    expect(ed.isActive('strike')).toBe(false);

    // A-09: Ctrl+K opens link input; A-12: bare domain normalizes to https://
    await act(async () => {
      dispatchKey(ed.view.dom, 'k', { ctrlKey: true });
    });
    const linkInput = await screen.findByTestId('toolbar-link-input');
    fireEvent.change(linkInput, { target: { value: 'example.com' } });
    fireEvent.click(screen.getByTestId('toolbar-link-apply'));
    expect(ed.isActive('link')).toBe(true);
    expect((ed.getAttributes('link') as { href?: string }).href).toBe('https://example.com');

    ed.destroy();
  });

  it('A-11: typing [text](url) inline converts to a link mark while keeping images, code spans, and unsafe schemes literal', () => {
    const ed = new Editor({
      extensions: createNotebookEditorExtensions(),
      content: { type: 'doc', content: [{ type: 'paragraph' }] }
    });
    ed.commands.focus('start');

    typeIntoEditor(ed, 'See [link](https://example.com) ');
    const pContent = ed.getJSON().content?.[0].content ?? [];
    expect(
      pContent.some(
        n =>
          'text' in n &&
          n.text === 'link' &&
          n.marks?.some(
            m => m.type === 'link' && (m.attrs as { href?: string })?.href === 'https://example.com'
          )
      )
    ).toBe(true);

    // Unsafe scheme stays literal
    typeIntoEditor(ed, '[bad](javascript:alert(1))');
    expect(ed.state.doc.textContent).toContain('[bad](javascript:alert(1))');

    ed.destroy();
  });

  it('A-08 & A-12 helpers: configures wide table cellMinWidth with scrollable wrapper CSS and normalizes bare domains without altering relative links', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const css = fs.readFileSync(
      path.resolve(process.cwd(), 'extensions/notebook/renderer/notebookEditor.css'),
      'utf8'
    );
    expect(css).toContain('.tableWrapper');
    expect(css).toContain('overflow-x: auto');
    expect(css).toContain('table-layout: auto');

    const ed = new Editor({
      element: document.createElement('div'),
      extensions: createNotebookEditorExtensions(),
      content: {
        type: 'doc',
        content: [
          {
            type: 'table',
            content: [
              {
                type: 'tableRow',
                content: ['A', 'B', 'C', 'D'].map(label => ({
                  type: 'tableHeader',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: label }] }]
                }))
              }
            ]
          }
        ]
      }
    });
    const wrapper = ed.view.dom.querySelector('.tableWrapper');
    const table = ed.view.dom.querySelector('table') as HTMLTableElement | null;
    expect(wrapper).toBeTruthy();
    expect(table?.style.minWidth).toBe('400px');

    // Table Tab navigation still advances across cells
    ed.commands.setTextSelection(4);
    const startFrom = ed.state.selection.from;
    dispatchKey(ed.view.dom, 'Tab');
    expect(ed.state.selection.from).toBeGreaterThan(startFrom);
    ed.destroy();

    // Bare domains get https:// while relative paths and explicit schemes remain unchanged
    expect(normalizeNotebookLinkInput('example.com')).toBe('https://example.com');
    expect(normalizeNotebookLinkInput('docs.darang.dev/guide?x=1#top')).toBe(
      'https://docs.darang.dev/guide?x=1#top'
    );
    expect(normalizeNotebookLinkInput('localhost:3000/api')).toBe('https://localhost:3000/api');
    expect(normalizeNotebookLinkInput('/docs/intro')).toBe('/docs/intro');
    expect(normalizeNotebookLinkInput('./readme.md')).toBe('./readme.md');
    expect(normalizeNotebookLinkInput('../other.md')).toBe('../other.md');
    expect(normalizeNotebookLinkInput('#section')).toBe('#section');
    expect(normalizeNotebookLinkInput('http://localhost:8080')).toBe('http://localhost:8080');
    expect(normalizeNotebookLinkInput('mailto:hi@darang.dev')).toBe('mailto:hi@darang.dev');
    expect(normalizeNotebookLinkInput('javascript:alert(1)')).toBe('javascript:alert(1)');
  });

  it('R-01: SelectionToolbar Turn into and ProseMirror drag-drop within 500ms of typing are each their own undo step', async () => {
    const { SelectionToolbar } = await import('@ext/notebook/renderer/SelectionToolbar');
    const ed = new Editor({
      element: document.createElement('div'),
      extensions: createNotebookEditorExtensions(),
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph' },
          { type: 'paragraph', content: [{ type: 'text', text: 'Second block' }] }
        ]
      }
    });
    document.body.appendChild(ed.view.dom.parentElement ?? ed.view.dom);

    render(<SelectionToolbar editor={ed} />);

    await act(async () => {
      ed.commands.focus('start');
      typeIntoEditor(ed, 'Quick note');
      ed.commands.setTextSelection({ from: 1, to: 11 });
    });

    const turnIntoBtn = await screen.findByTestId('toolbar-turn-into');
    fireEvent.click(turnIntoBtn);
    const h1Option = await screen.findByTestId('turn-into-h1');
    fireEvent.click(h1Option);

    expect(ed.getJSON().content?.[0]?.type).toBe('heading');

    // Undo reverts only Turn into, preserving the typed text
    await act(async () => {
      ed.commands.undo();
    });
    expect(ed.getJSON().content?.[0]?.type).toBe('paragraph');
    expect(ed.state.doc.firstChild?.textContent).toBe('Quick note');

    // Drag/drop transaction within 500ms of typing also forms its own undo step
    await act(async () => {
      const firstNode = ed.state.doc.firstChild!;
      const dropTr = ed.state.tr
        .delete(0, firstNode.nodeSize)
        .insert(ed.state.doc.lastChild!.nodeSize, firstNode)
        .setMeta('uiEvent', 'drop');
      ed.view.dispatch(dropTr);
    });
    expect([ed.state.doc.child(0).textContent, ed.state.doc.child(1).textContent]).toEqual([
      'Second block',
      'Quick note'
    ]);

    await act(async () => {
      ed.commands.undo();
    });
    expect([ed.state.doc.child(0).textContent, ed.state.doc.child(1).textContent]).toEqual([
      'Quick note',
      'Second block'
    ]);

    ed.destroy();
  });

  it('R2-F4: block menu Turn into -> Quote works on a trailing taskList even when the portaled menu item sits below editor host bottom', async () => {
    seedNotebookTab('tab-f4-portal', 'F4 Portal Note', {
      type: 'doc',
      content: [
        {
          type: 'taskList',
          content: [
            {
              type: 'taskItem',
              attrs: { checked: false },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'CheckTaskA' }] }]
            },
            {
              type: 'taskItem',
              attrs: { checked: true },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'CheckTaskB' }] }]
            }
          ]
        }
      ]
    });

    const { container } = render(<NotebookEditor tabId="tab-f4-portal" />);
    const bodyEl = await screen.findByTestId('notebook-editor-body');
    const editor = (bodyEl as unknown as { editor: Editor }).editor;
    const host = container.querySelector('.notebook-editor-host') as HTMLElement;
    vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 700, 200));

    const gripBtn = screen.getByTestId('notebook-drag-handle');
    await act(async () => {
      gripBtn.focus();
      fireEvent.click(gripBtn);
    });

    const turnInto = await screen.findByRole('menuitem', { name: /Turn into/ });
    await act(async () => {
      fireEvent.mouseEnter(turnInto);
      fireEvent.click(turnInto);
    });

    const quoteItem = await screen.findByRole('menuitem', { name: 'Quote' });
    await act(async () => {
      fireEvent.mouseDown(quoteItem, { button: 0, clientX: 600, clientY: 500 });
      fireEvent.click(quoteItem);
    });

    expect(editor.getJSON().content).toHaveLength(1);
    expect(editor.getJSON().content?.[0]?.type).toBe('blockquote');
    expect(editor.getJSON().content?.[0]?.content?.[0]?.type).toBe('taskList');
    expect(editor.state.doc.textContent).toContain('CheckTaskA');
    expect(editor.state.doc.textContent).toContain('CheckTaskB');

    await act(async () => {
      editor.commands.undo();
    });
    expect(editor.getJSON().content?.[0]?.type).toBe('taskList');
  });

  it('R2-F4: SelectionToolbar Turn into converts multi-item lists with links and nesting into all targets in one undo step', async () => {
    const { SelectionToolbar } = await import('@ext/notebook/renderer/SelectionToolbar');
    const ed = new Editor({
      element: document.createElement('div'),
      extensions: createNotebookEditorExtensions(),
      content: {
        type: 'doc',
        content: [
          {
            type: 'taskList',
            content: [
              {
                type: 'taskItem',
                attrs: { checked: false },
                content: [
                  {
                    type: 'paragraph',
                    content: [
                      {
                        type: 'text',
                        text: 'TaskAlpha',
                        marks: [{ type: 'link', attrs: { href: 'https://example.com/a' } }]
                      }
                    ]
                  },
                  {
                    type: 'taskList',
                    content: [
                      {
                        type: 'taskItem',
                        attrs: { checked: true },
                        content: [
                          { type: 'paragraph', content: [{ type: 'text', text: 'SubTask' }] }
                        ]
                      }
                    ]
                  }
                ]
              },
              {
                type: 'taskItem',
                attrs: { checked: false },
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'TaskBeta' }] }]
              }
            ]
          }
        ]
      }
    });
    document.body.appendChild(ed.view.dom.parentElement ?? ed.view.dom);
    render(<SelectionToolbar editor={ed} />);

    const selectFirstText = async () => {
      await act(async () => {
        ed.commands.focus();
        ed.commands.setTextSelection({ from: 3, to: 8 });
      });
    };

    const runToolbarTurnInto = async (testId: string) => {
      await selectFirstText();
      fireEvent.click(await screen.findByTestId('toolbar-turn-into'));
      fireEvent.click(await screen.findByTestId(testId));
    };

    // Quote wraps the whole taskList without losing links or nesting, and undoes in 1 step
    await runToolbarTurnInto('turn-into-blockquote');
    expect(ed.getJSON().content?.[0]?.type).toBe('blockquote');
    expect(ed.getJSON().content?.[0]?.content?.[0]?.type).toBe('taskList');
    expect(JSON.stringify(ed.getJSON())).toContain('https://example.com/a');
    expect(JSON.stringify(ed.getJSON())).toContain('SubTask');
    expect(JSON.stringify(ed.getJSON())).toContain('TaskBeta');
    await act(async () => {
      ed.commands.undo();
    });
    expect(ed.getJSON().content?.[0]?.type).toBe('taskList');

    // Heading 1, Text, Bulleted list, Numbered list, To-do list, Code block all preserve items, links, and undo in 1 step
    for (const [testId, expectedType] of [
      ['turn-into-h1', 'heading'],
      ['turn-into-paragraph', 'paragraph'],
      ['turn-into-bulletList', 'bulletList'],
      ['turn-into-orderedList', 'orderedList'],
      ['turn-into-taskList', 'taskList'],
      ['turn-into-codeBlock', 'codeBlock']
    ] as const) {
      await runToolbarTurnInto(testId);
      expect(ed.getJSON().content?.[0]?.type).toBe(expectedType);
      expect(ed.state.doc.textContent).toContain('TaskAlpha');
      expect(ed.state.doc.textContent).toContain('SubTask');
      expect(ed.state.doc.textContent).toContain('TaskBeta');
      if (expectedType !== 'codeBlock') {
        expect(JSON.stringify(ed.getJSON())).toContain('https://example.com/a');
      } else {
        expect(ed.state.doc.textContent).toContain('https://example.com/a');
      }
      await act(async () => {
        ed.commands.undo();
      });
      expect(ed.getJSON().content?.[0]?.type).toBe('taskList');
    }

    ed.destroy();
  });

  it('strips default null block colour attributes on editor updates so uncoloured docs stay clean', async () => {
    seedNotebookTab('tab-strip', 'Plain Note');
    render(<NotebookEditor tabId="tab-strip" />);

    const editable = await screen.findByTestId('notebook-editor-body');
    const editor = (editable as unknown as { editor: Editor }).editor;
    await act(async () => {
      editable.focus();
      editor.commands.setTextSelection(1);
      typeIntoEditor(editor, 'Hello');
    });

    const saved = useNotebookStore.getState().getDocument('tab-strip');
    expect(saved?.doc).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] }]
    });
  });
});

describe('NotebookEditor — Nested pages (pageBlock, slash command, cycle guard, StrictMode)', () => {
  it('disables /page with a reason in .dnb file tabs and hides it inside tables', async () => {
    const { filterPageSlashCommands } = await import('@ext/notebook/renderer/pageSlashCommands');

    const fileEd = new Editor({
      extensions: createNotebookEditorExtensions({ canCreateChildPage: false }),
      content: { type: 'doc', content: [{ type: 'paragraph' }] }
    });
    const fileItems = filterPageSlashCommands('page', fileEd);
    expect(fileItems.map(i => i.id)).toEqual(['page', 'pageLink']);
    expect(fileItems.every(i => i.disabled && i.description.includes('.dnb'))).toBe(true);
    fileEd.destroy();

    const tableEd = new Editor({
      extensions: createNotebookEditorExtensions({ canCreateChildPage: true }),
      content: {
        type: 'doc',
        content: [
          {
            type: 'table',
            content: [
              {
                type: 'tableRow',
                content: [{ type: 'tableCell', content: [{ type: 'paragraph' }] }]
              }
            ]
          }
        ]
      }
    });
    tableEd.commands.setTextSelection(4);
    expect(tableEd.isActive('table')).toBe(true);
    expect(filterPageSlashCommands('page', tableEd)).toEqual([]);
    tableEd.destroy();
  });

  it('blocks pasting a pageBlock into itself or inside a table', () => {
    const blockedMessages: string[] = [];
    const ed = new Editor({
      extensions: createNotebookEditorExtensions({
        getCurrentDocId: () => 'doc-self',
        onBlockedPagePaste: msg => blockedMessages.push(msg)
      }),
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'hello' }] },
          {
            type: 'table',
            content: [
              {
                type: 'tableRow',
                content: [{ type: 'tableCell', content: [{ type: 'paragraph' }] }]
              }
            ]
          }
        ]
      }
    });

    const pageSlice = new Slice(
      ed.state.schema.nodeFromJSON({
        type: 'doc',
        content: [{ type: 'pageBlock', attrs: { pageId: 'doc-self', title: 'Self' } }]
      }).content,
      0,
      0
    );

    ed.commands.setTextSelection(1);
    let handled = false;
    ed.view.someProp('handlePaste', fn => {
      if (fn(ed.view, new Event('paste') as ClipboardEvent, pageSlice)) {
        handled = true;
        return true;
      }
      return false;
    });
    expect(handled).toBe(true);
    expect(blockedMessages[0]).toContain('itself');
    expect(JSON.stringify(ed.getJSON())).not.toContain('pageBlock');

    // Also blocks valid other-page paste inside a table cell.
    const otherPageSlice = new Slice(
      ed.state.schema.nodeFromJSON({
        type: 'doc',
        content: [{ type: 'pageBlock', attrs: { pageId: 'doc-other', title: 'Other' } }]
      }).content,
      0,
      0
    );
    ed.commands.setTextSelection(11);
    expect(ed.isActive('table')).toBe(true);
    let tableHandled = false;
    ed.view.someProp('handlePaste', fn => {
      if (fn(ed.view, new Event('paste') as ClipboardEvent, otherPageSlice)) {
        tableHandled = true;
        return true;
      }
      return false;
    });
    expect(tableHandled).toBe(true);
    expect(blockedMessages[1]).toContain('table');
    expect(JSON.stringify(ed.getJSON())).not.toContain('pageBlock');
    ed.destroy();
  });

  it('selects pageBlock first on Backspace from following paragraph, deletes only link on second Backspace, and restores on undo', async () => {
    const { NodeSelection } = await import('@tiptap/pm/state');
    seedNotebookTab('tab-pb-undo', 'Parent', {
      type: 'doc',
      content: [
        { type: 'pageBlock', attrs: { pageId: 'child-undo', title: 'Child' } },
        { type: 'paragraph' }
      ]
    });

    render(<NotebookEditor tabId="tab-pb-undo" />);
    const bodyEl = await screen.findByTestId('notebook-editor-body');
    const editor = (bodyEl as unknown as { editor: Editor }).editor;

    // Place caret in paragraph immediately after pageBlock (pos 2).
    await act(async () => {
      editor.commands.setTextSelection(2);
    });
    expect(editor.state.selection.from).toBe(2);
    await act(async () => {
      dispatchKey(bodyEl, 'Backspace');
    });
    expect(editor.state.selection).toBeInstanceOf(NodeSelection);

    // Second Backspace removes only the pageBlock link.
    await act(async () => {
      dispatchKey(bodyEl, 'Backspace');
    });
    expect(JSON.stringify(editor.getJSON())).not.toContain('pageBlock');

    // Undo restores the pageBlock link.
    await act(async () => {
      editor.commands.undo();
    });
    expect(JSON.stringify(editor.getJSON())).toContain('child-undo');
  });

  it('omits Duplicate and Turn into from pageBlock block menu and exposes Delete page permanently and Colour submenu', async () => {
    const { useCloudStore } = await import('@renderer/store/cloud.store');
    useCloudStore.setState({
      documents: [
        {
          id: 'child-menu',
          userId: 'u1',
          name: 'Child Menu',
          type: 'notebook',
          content: '{}',
          createdAt: '',
          updatedAt: ''
        }
      ],
      hasLoaded: true
    });
    seedNotebookTab('tab-pb-menu', 'Parent', {
      type: 'doc',
      content: [{ type: 'pageBlock', attrs: { pageId: 'child-menu', title: 'Child Menu' } }]
    });

    render(<NotebookEditor tabId="tab-pb-menu" />);
    const bodyEl = await screen.findByTestId('notebook-editor-body');
    const editor = (bodyEl as unknown as { editor: Editor }).editor;
    editor.commands.setNodeSelection(0);

    const grip = await screen.findByTestId('notebook-drag-handle');
    fireEvent.click(grip);

    expect(await screen.findByRole('menuitem', { name: 'Delete' })).toBeDefined();
    expect(screen.getByRole('menuitem', { name: 'Delete page permanently' })).toBeDefined();
    expect(screen.queryByRole('menuitem', { name: 'Duplicate' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Turn into' })).toBeNull();

    const colourItem = screen.getByRole('menuitem', { name: /Colour/ });
    expect(colourItem.getAttribute('aria-disabled')).not.toBe('true');

    await act(async () => {
      fireEvent.mouseEnter(colourItem);
      fireEvent.click(colourItem);
    });
    const blueBg = await screen.findByRole('menuitem', { name: 'Blue background' });
    await act(async () => {
      fireEvent.click(blueBg);
    });
    expect(editor.getJSON().content?.[0]?.attrs).toMatchObject({ blockBackground: 'blue' });

    await act(async () => {
      editor.commands.undo();
    });
    expect(editor.getJSON().content?.[0]?.attrs).toMatchObject({ blockBackground: null });
  });

  it('does not freeze editing or externalDocSync if a pageBlock is inside a table, while blocking inserting more', () => {
    const ed = new Editor({
      extensions: createNotebookEditorExtensions(),
      content: {
        type: 'doc',
        content: [
          {
            type: 'table',
            content: [
              {
                type: 'tableRow',
                content: [
                  {
                    type: 'tableCell',
                    content: [{ type: 'pageBlock', attrs: { pageId: 'bad-p', title: 'Bad' } }]
                  }
                ]
              }
            ]
          },
          { type: 'paragraph', content: [{ type: 'text', text: 'Editable tail' }] }
        ]
      }
    });

    // Editing trailing paragraph outside the table must still work.
    const tailPos = ed.state.doc.content.size - 1;
    ed.commands.insertContentAt(tailPos, ' works');
    expect(ed.state.doc.textContent).toContain('Editable tail works');

    // Deleting the offending pageBlock inside the table must still work.
    let pagePos = -1;
    let pageSize = 0;
    ed.state.doc.descendants((node, pos) => {
      if (node.type.name === 'pageBlock') {
        pagePos = pos;
        pageSize = node.nodeSize;
        return false;
      }
      return true;
    });
    expect(pagePos).toBeGreaterThan(0);
    ed.view.dispatch(ed.state.tr.delete(pagePos, pagePos + pageSize));
    expect(JSON.stringify(ed.getJSON())).not.toContain('bad-p');

    // Inserting a new pageBlock inside a table must still be blocked.
    ed.commands.setTextSelection(4);
    ed.view.dispatch(
      ed.state.tr.insert(
        4,
        ed.state.schema.nodes.pageBlock.create({ pageId: 'blocked-p', title: 'Blocked' })
      )
    );
    expect(JSON.stringify(ed.getJSON())).not.toContain('blocked-p');
    ed.destroy();
  });

  it('surfaces /page creation errors and notifies onOrphanedChildPage when editor is destroyed mid-flight', async () => {
    const { SLASH_COMMANDS } = await import('@ext/notebook/renderer/SlashMenu');
    const pageCmd = SLASH_COMMANDS.find(c => c.id === 'page')!;
    const errors: string[] = [];
    const orphaned: Array<{ pageId: string; title: string }> = [];

    const errEd = new Editor({
      extensions: createNotebookEditorExtensions({
        canCreateChildPage: true,
        onCreateChildPage: async () => {
          throw new Error('Could not save parent notebook');
        },
        onCreateChildPageError: msg => errors.push(msg)
      }),
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '/page' }] }]
      }
    });
    pageCmd.command(errEd, { from: 1, to: 6 });
    await waitFor(() => {
      expect(errors).toEqual(['Could not save parent notebook']);
    });
    errEd.destroy();

    let resolveCreate!: (val: { pageId: string; title: string }) => void;
    const unmountEd = new Editor({
      extensions: createNotebookEditorExtensions({
        canCreateChildPage: true,
        onCreateChildPage: () =>
          new Promise(resolve => {
            resolveCreate = resolve;
          }),
        onOrphanedChildPage: created => orphaned.push(created)
      }),
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '/page' }] }]
      }
    });
    pageCmd.command(unmountEd, { from: 1, to: 6 });
    unmountEd.destroy();
    resolveCreate({ pageId: 'orphan-1', title: 'Untitled' });
    await waitFor(() => {
      expect(orphaned).toEqual([{ pageId: 'orphan-1', title: 'Untitled' }]);
    });
  });

  it('renders breadcrumbs and pageBlock cleanly under React StrictMode', async () => {
    const { useCloudStore } = await import('@renderer/store/cloud.store');
    const parentContent = JSON.stringify({
      version: 2,
      title: 'Parent Strict',
      doc: {
        type: 'doc',
        content: [{ type: 'pageBlock', attrs: { pageId: 'strict-child', title: 'Child Strict' } }]
      },
      createdAt: '2026-11-27T00:00:00.000Z',
      updatedAt: '2026-11-27T00:00:00.000Z'
    });
    const childContent = JSON.stringify({
      version: 2,
      title: 'Child Strict',
      doc: {
        type: 'doc',
        content: [{ type: 'pageBlock', attrs: { pageId: 'strict-leaf', title: 'Leaf Strict' } }]
      },
      createdAt: '2026-11-27T00:00:00.000Z',
      updatedAt: '2026-11-27T00:00:00.000Z'
    });
    useCloudStore.setState({
      hasLoaded: true,
      documents: [
        {
          id: 'strict-parent',
          userId: 'u1',
          name: 'Parent Strict',
          type: 'notebook',
          content: parentContent,
          createdAt: '',
          updatedAt: ''
        },
        {
          id: 'strict-child',
          userId: 'u1',
          name: 'Child Strict',
          type: 'notebook',
          content: childContent,
          createdAt: '',
          updatedAt: ''
        },
        {
          id: 'strict-leaf',
          userId: 'u1',
          name: 'Leaf Strict',
          type: 'notebook',
          content: '{}',
          createdAt: '',
          updatedAt: ''
        }
      ]
    });

    const tabId = useTabsStore
      .getState()
      .openCloudDocumentTab('strict-child', 'Child Strict', 'notebook', childContent);
    useNotebookStore.getState().loadNotebook(tabId, {
      version: 2,
      title: 'Child Strict',
      doc: {
        type: 'doc',
        content: [{ type: 'pageBlock', attrs: { pageId: 'strict-leaf', title: 'Leaf Strict' } }]
      },
      createdAt: '',
      updatedAt: ''
    });

    const { unmount } = render(
      <StrictMode>
        <NotebookEditor tabId={tabId} />
      </StrictMode>
    );

    expect(await screen.findByTestId('notebook-breadcrumbs')).toBeDefined();
    expect(screen.getByTestId('breadcrumb-item-strict-parent').textContent).toBe('Parent Strict');
    expect((await screen.findByTestId('notebook-page-block-link')).textContent).toContain(
      'Leaf Strict'
    );
    unmount();
  });

  it('supports /link slash ranking, .dnb/table guards, self-link paste guard, and pageLink block menu (Duplicate, Colour, no Delete page permanently)', async () => {
    const { filterSlashCommands } = await import('@ext/notebook/renderer/SlashMenu');
    const { useCloudStore } = await import('@renderer/store/cloud.store');

    const ed = new Editor({
      extensions: createNotebookEditorExtensions({ canCreateChildPage: true }),
      content: { type: 'doc', content: [{ type: 'paragraph' }] }
    });
    const pageHits = filterSlashCommands('page', ed);
    expect(pageHits.map(i => i.id).slice(0, 2)).toEqual(['page', 'pageLink']);
    const linkHits = filterSlashCommands('link', ed);
    expect(linkHits[0]?.id).toBe('pageLink');
    ed.destroy();

    const fileEd = new Editor({
      extensions: createNotebookEditorExtensions({ canCreateChildPage: false }),
      content: { type: 'doc', content: [{ type: 'paragraph' }] }
    });
    const disabledLink = filterSlashCommands('link', fileEd).find(i => i.id === 'pageLink');
    expect(disabledLink?.disabled).toBe(true);
    expect(disabledLink?.description).toContain('.dnb');
    fileEd.destroy();

    // Paste guard: blocks pasting a pageLink to the current doc, allows linking another doc.
    const blocked: string[] = [];
    const pasteEd = new Editor({
      extensions: createNotebookEditorExtensions({
        getCurrentDocId: () => 'doc-self',
        onBlockedPagePaste: msg => blocked.push(msg)
      }),
      content: { type: 'doc', content: [{ type: 'paragraph' }] }
    });
    const selfSlice = new Slice(
      pasteEd.state.schema.nodeFromJSON({
        type: 'doc',
        content: [{ type: 'pageLink', attrs: { pageId: 'doc-self', title: 'Self' } }]
      }).content,
      0,
      0
    );
    pasteEd.commands.setTextSelection(1);
    let handled = false;
    pasteEd.view.someProp('handlePaste', fn => {
      if (fn(pasteEd.view, new Event('paste') as ClipboardEvent, selfSlice)) {
        handled = true;
        return true;
      }
      return false;
    });
    expect(handled).toBe(true);
    expect(blocked[0]).toContain('itself');
    expect(JSON.stringify(pasteEd.getJSON())).not.toContain('pageLink');
    pasteEd.destroy();

    // Block menu on pageLink: Delete, Duplicate, Colour; NO Delete page permanently, NO Turn into.
    useCloudStore.setState({
      documents: [
        {
          id: 'link-target',
          userId: 'u1',
          name: 'Linked Target',
          type: 'notebook',
          content: '{}',
          createdAt: '',
          updatedAt: ''
        }
      ],
      hasLoaded: true
    });
    seedNotebookTab('tab-link-menu', 'Linker', {
      type: 'doc',
      content: [{ type: 'pageLink', attrs: { pageId: 'link-target', title: 'Linked Target' } }]
    });

    render(<NotebookEditor tabId="tab-link-menu" />);
    const bodyEl = await screen.findByTestId('notebook-editor-body');
    const mountedEditor = (bodyEl as unknown as { editor: Editor }).editor;
    mountedEditor.commands.setNodeSelection(0);

    // SelectionToolbar stays hidden on pageLink NodeSelection.
    expect(screen.queryByTestId('notebook-selection-toolbar')).toBeNull();

    const grip = await screen.findByTestId('notebook-drag-handle');
    fireEvent.click(grip);

    expect(await screen.findByRole('menuitem', { name: 'Delete' })).toBeDefined();
    const dupItem = screen.getByRole('menuitem', { name: 'Duplicate' });
    expect(dupItem).toBeDefined();
    expect(screen.getByRole('menuitem', { name: /Colour/ })).toBeDefined();
    expect(screen.queryByRole('menuitem', { name: 'Delete page permanently' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Turn into' })).toBeNull();

    await act(async () => {
      fireEvent.click(dupItem);
    });
    expect(mountedEditor.getJSON().content?.filter(node => node.type === 'pageLink')).toHaveLength(
      2
    );
  });

  it('does not trigger false dirty state or spurious replaceWith for unsorted marks, omitted pageBlock.title, or plain notes', async () => {
    const doc = seedNotebookTab('tab-canon', 'Canonical', {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'styled',
              marks: [{ type: 'bold' }, { type: 'textColor', attrs: { color: 'red' } }]
            }
          ]
        },
        { type: 'pageBlock', attrs: { pageId: 'p-canon' } }
      ]
    });
    expect(doc.doc.content).toHaveLength(2);

    render(<NotebookEditor tabId="tab-canon" />);
    const bodyEl = await screen.findByTestId('notebook-editor-body');
    const editor = (bodyEl as unknown as { editor: Editor }).editor;
    expect(editor).toBeDefined();

    // Wait a tick for effects to settle; no externalDocSync replaceWith or dirty state should occur.
    await sleep(30);
    expect(useNotebookStore.getState().isDirty('tab-canon')).toBe(false);
    expect(scheduleAutosaveMock).not.toHaveBeenCalled();

    // Even after a real edit + undo (which writes editor.getJSON() back to the store), isDirty returns false.
    await act(async () => {
      editor.commands.insertContentAt(1, 'x');
    });
    expect(useNotebookStore.getState().isDirty('tab-canon')).toBe(true);
    await act(async () => {
      editor.commands.undo();
    });
    expect(useNotebookStore.getState().isDirty('tab-canon')).toBe(false);

    // Plain note with none of the new features also stays clean on mount and after edit + undo.
    seedNotebookTab('tab-plain', 'Plain', {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Heading' }] },
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'bold italic',
              marks: [{ type: 'bold' }, { type: 'italic' }]
            }
          ]
        }
      ]
    });
    const renderPlain = render(<NotebookEditor tabId="tab-plain" />);
    const plainBodies = await screen.findAllByTestId('notebook-editor-body');
    const plainEditor = (plainBodies[plainBodies.length - 1] as unknown as { editor: Editor })
      .editor;
    await sleep(30);
    expect(useNotebookStore.getState().isDirty('tab-plain')).toBe(false);
    await act(async () => {
      plainEditor.commands.insertContentAt(1, 'x');
    });
    await act(async () => {
      plainEditor.commands.undo();
    });
    expect(useNotebookStore.getState().isDirty('tab-plain')).toBe(false);
    renderPlain.unmount();
  });

  it('leaves a TextSelection after /page insertion even when followed by an existing pageBlock (LREV-3)', async () => {
    const { filterSlashCommands } = await import('@ext/notebook/renderer/SlashMenu');
    const editor = new Editor({
      extensions: createNotebookEditorExtensions({
        canCreateChildPage: true,
        onCreateChildPage: async () => ({ pageId: 'created-child', title: 'Created Child' })
      }),
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: '/page' }] },
          { type: 'pageBlock', attrs: { pageId: 'existing-child', title: 'Existing Child' } },
          { type: 'paragraph', content: [{ type: 'text', text: 'tail' }] }
        ]
      }
    });

    const pageCmd = filterSlashCommands('page', editor).find(item => item.id === 'page');
    expect(pageCmd).toBeDefined();
    pageCmd!.command(editor, { from: 1, to: 6 });
    await sleep(10);

    expect(editor.state.selection).toBeInstanceOf(TextSelection);
    expect(editor.state.selection).not.toBeInstanceOf(NodeSelection);
    expect(editor.getJSON().content?.map(n => n.type)).toEqual([
      'pageBlock',
      'paragraph',
      'pageBlock',
      'paragraph'
    ]);
    editor.destroy();
  });
});
