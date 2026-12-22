// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Editor } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';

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
import { stripDefaultNotebookAttrs } from '@ext/notebook/shared/notebookDocument';
import type { ProseMirrorDoc } from '@ext/notebook/shared/notebookTypes';
import {
  NotebookPageLinkPickerHost,
  insertPageLinkAtRange
} from '@ext/notebook/renderer/NotebookPageLinkPickerHost';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';
import { activateRendererExtensions } from '@host/renderer/lifecycle';

const { RENDERER_EXTENSIONS } = await import('@ext/registry/rendererPackaged');
const { useCloudStore } = await import('@renderer/store/cloud.store');
const { useTabsStore } = await import('@renderer/store/tabs.store');
activateRendererExtensions(RENDERER_EXTENSIONS);

function makeDoc(id: string, name: string, childIds: string[] = []) {
  return {
    id,
    userId: 'u1',
    name,
    type: 'notebook' as const,
    content: JSON.stringify({
      version: 2,
      title: name,
      doc: {
        type: 'doc',
        content:
          childIds.length > 0
            ? childIds.map(pageId => ({ type: 'pageBlock', attrs: { pageId, title: pageId } }))
            : [{ type: 'paragraph' }]
      },
      createdAt: '2026-11-27T00:00:00.000Z',
      updatedAt: '2026-11-27T00:00:00.000Z'
    }),
    createdAt: '2026-11-27T00:00:00.000Z',
    updatedAt: '2026-11-27T00:00:00.000Z'
  };
}

describe('PageLinkPicker and NotebookPageLinkPickerHost', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useCloudStore.setState({ documents: [], folderTree: null, hasLoaded: true, error: null });
    useTabsStore.setState({ tabs: [], activeTabId: null });
    useNotebookStore.setState({
      notebooks: {},
      savedHashes: {},
      loadErrors: {},
      saveErrors: {},
      editorStates: {},
      pendingTitleFocusTabIds: {}
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('filters by title, shows ancestor paths & conflict badge, guards IME, supports keyboard/Escape, and inserts in 1 undo step', () => {
    useCloudStore.setState({
      documents: [
        makeDoc('current-doc', 'Current'),
        makeDoc('parent-1', 'Alpha Root', ['dup-1']),
        makeDoc('parent-2', 'Beta Root', ['dup-2']),
        makeDoc('dup-1', 'Shared Name'),
        makeDoc('dup-2', 'Shared Name'),
        makeDoc('conf-1', 'Shared Name (conflict 20261127-0100)')
      ]
    });

    const tabId = useTabsStore
      .getState()
      .openCloudDocumentTab('current-doc', 'Current', 'notebook', '{}');
    useTabsStore.getState().setActiveTab(tabId);

    const editor = new Editor({
      extensions: createNotebookEditorExtensions(),
      content: { type: 'doc', content: [{ type: 'paragraph' }] }
    });
    const focusSpy = vi.spyOn(editor.view, 'focus');
    const onClose = vi.fn();

    const { rerender, unmount } = render(
      <StrictMode>
        <NotebookPageLinkPickerHost
          tabId={tabId}
          isFileTab={false}
          currentDocId="current-doc"
          editor={editor}
          pickerRequest={{ anchorRect: new DOMRect(40, 80, 4, 18), range: { from: 1, to: 1 } }}
          onClose={onClose}
        />
      </StrictMode>
    );

    expect(screen.queryByTestId('page-link-option-current-doc')).toBeNull();
    expect(screen.getByTestId('page-link-option-path-dup-1').textContent).toBe('Alpha Root');
    expect(screen.getByTestId('page-link-option-path-dup-2').textContent).toBe('Beta Root');
    expect(screen.getByTestId('page-link-conflict-conf-1').textContent).toBe('Conflict');

    const search = screen.getByTestId('page-link-picker-search');

    // Empty search result message.
    fireEvent.change(search, { target: { value: 'does-not-exist' } });
    expect(screen.getByTestId('page-link-picker-empty').textContent).toContain('No matching pages');

    // Filter to Shared Name and guard IME composition on Enter.
    fireEvent.change(search, { target: { value: 'Shared' } });
    fireEvent.compositionStart(search);
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true });
    expect(JSON.stringify(editor.getJSON())).not.toContain('pageLink');
    fireEvent.compositionEnd(search);

    // ArrowDown moves to second option (Beta Root -> dup-2), Enter inserts it.
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    fireEvent.keyDown(search, { key: 'Enter' });

    expect(onClose).toHaveBeenCalledTimes(1);
    const jsonAfterInsert = editor.getJSON();
    expect(jsonAfterInsert.content?.[0]).toMatchObject({
      type: 'pageLink',
      attrs: { pageId: 'dup-2', title: 'Shared Name' }
    });
    // Caret is left in trailing paragraph after the inserted block.
    expect(jsonAfterInsert.content?.[1]?.type).toBe('paragraph');
    expect(editor.state.selection.from).toBeGreaterThan(1);

    // Single undo step reverts both the pageLink and its trailing paragraph back to empty paragraph.
    expect(editor.commands.undo()).toBe(true);
    expect(stripDefaultNotebookAttrs(editor.getJSON() as ProseMirrorDoc)).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph' }]
    });

    // Re-render and test Escape restores caret/focus without inserting, and outside click closes.
    onClose.mockClear();
    focusSpy.mockClear();
    rerender(
      <StrictMode>
        <NotebookPageLinkPickerHost
          tabId={tabId}
          isFileTab={false}
          currentDocId="current-doc"
          editor={editor}
          pickerRequest={{ anchorRect: new DOMRect(40, 80, 4, 18), range: { from: 1, to: 1 } }}
          onClose={onClose}
        />
      </StrictMode>
    );
    fireEvent.keyDown(screen.getByTestId('notebook-page-link-picker'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(focusSpy).toHaveBeenCalled();

    // Tab change closes picker automatically without inserting.
    onClose.mockClear();
    act(() => {
      useTabsStore.getState().openExtensionTab('notebook', {}, { title: 'Another Tab' });
    });
    expect(onClose).toHaveBeenCalled();

    unmount();
    editor.destroy();
  });

  it('closes on outside pointerdown and supports direct mouse selection', () => {
    useCloudStore.setState({ documents: [makeDoc('target-a', 'Target A')] });
    const tabId = useTabsStore.getState().openExtensionTab('notebook', {}, { title: 'Draft' });
    useTabsStore.getState().setActiveTab(tabId);

    const editor = new Editor({
      extensions: createNotebookEditorExtensions(),
      content: { type: 'doc', content: [{ type: 'paragraph' }] }
    });
    const onClose = vi.fn();

    render(
      <NotebookPageLinkPickerHost
        tabId={tabId}
        isFileTab={false}
        editor={editor}
        pickerRequest={{ anchorRect: new DOMRect(20, 40, 4, 16), range: { from: 1, to: 1 } }}
        onClose={onClose}
      />
    );

    fireEvent.pointerDown(document.body);
    expect(onClose).toHaveBeenCalledTimes(1);

    onClose.mockClear();
    fireEvent.click(screen.getByTestId('page-link-option-target-a'));
    expect(JSON.stringify(editor.getJSON())).toContain('"pageId":"target-a"');
    expect(onClose).toHaveBeenCalledTimes(1);
    editor.destroy();
  });

  it('refuses insertPageLinkAtRange inside a table or destroyed editor', () => {
    const editor = new Editor({
      extensions: createNotebookEditorExtensions(),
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
    editor.commands.setTextSelection(4);
    expect(insertPageLinkAtRange(editor, { id: 'p1', title: 'P1' })).toBe(false);
    editor.destroy();
    expect(insertPageLinkAtRange(editor, { id: 'p1', title: 'P1' })).toBe(false);
  });

  it('closes immediately on externalDocSync, undo, or doc changes and never inserts at a stale range (LREV-2)', () => {
    useCloudStore.setState({ documents: [makeDoc('target-a', 'Target A')] });
    const tabId = useTabsStore.getState().openExtensionTab('notebook', {}, { title: 'Note' });
    useTabsStore.getState().setActiveTab(tabId);

    // Case A: externalDocSync replaces doc while picker is open
    const editorA = new Editor({
      extensions: createNotebookEditorExtensions(),
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Before' }] }]
      }
    });
    const onCloseA = vi.fn();
    const { unmount: unmountA } = render(
      <NotebookPageLinkPickerHost
        tabId={tabId}
        isFileTab={false}
        editor={editorA}
        pickerRequest={{
          anchorRect: new DOMRect(20, 40, 4, 16),
          range: { from: 7, to: 7 },
          doc: editorA.state.doc
        }}
        onClose={onCloseA}
      />
    );

    act(() => {
      const replacement = editorA.schema.nodeFromJSON({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Remote' }] }]
      });
      editorA.view.dispatch(
        editorA.state.tr
          .replaceWith(0, editorA.state.doc.content.size, replacement.content)
          .setMeta('externalDocSync', true)
      );
    });
    expect(onCloseA).toHaveBeenCalledTimes(1);
    // Even if a click fires before React unmounts, stale doc blocks insertion.
    fireEvent.click(screen.getByTestId('page-link-option-target-a'));
    expect(JSON.stringify(editorA.getJSON())).not.toContain('pageLink');
    expect(editorA.getText()).toBe('Remote');
    unmountA();
    editorA.destroy();

    // Case B: undo restores /link while picker is open -> closes picker without inserting
    const editorB = new Editor({
      extensions: createNotebookEditorExtensions(),
      content: { type: 'doc', content: [{ type: 'paragraph' }] }
    });
    editorB.commands.insertContentAt(1, '/link');
    editorB.view.dispatch(closeHistory(editorB.state.tr));
    editorB.commands.deleteRange({ from: 1, to: 6 });

    const onCloseB = vi.fn();
    const { unmount: unmountB } = render(
      <NotebookPageLinkPickerHost
        tabId={tabId}
        isFileTab={false}
        editor={editorB}
        pickerRequest={{
          anchorRect: new DOMRect(20, 40, 4, 16),
          range: { from: 1, to: 1 },
          doc: editorB.state.doc
        }}
        onClose={onCloseB}
      />
    );

    act(() => {
      editorB.commands.undo();
    });
    expect(onCloseB).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('page-link-option-target-a'));
    expect(JSON.stringify(editorB.getJSON())).not.toContain('pageLink');
    expect(editorB.getText()).toBe('/link');
    unmountB();
    editorB.destroy();
  });

  it('leaves a TextSelection after inserting before an existing pageBlock or atom block, never a NodeSelection (LREV-3)', () => {
    const editor = new Editor({
      extensions: createNotebookEditorExtensions(),
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph' },
          { type: 'pageBlock', attrs: { pageId: 'existing-child', title: 'Existing Child' } },
          { type: 'paragraph', content: [{ type: 'text', text: 'after' }] }
        ]
      }
    });

    const ok = insertPageLinkAtRange(
      editor,
      { id: 'linked-page', title: 'Linked Page' },
      { from: 1, to: 1 }
    );
    expect(ok).toBe(true);
    expect(editor.state.selection).toBeInstanceOf(TextSelection);
    expect(editor.state.selection).not.toBeInstanceOf(NodeSelection);
    expect(editor.getJSON().content?.map(n => n.type)).toEqual([
      'pageLink',
      'paragraph',
      'pageBlock',
      'paragraph'
    ]);
    // Typing into the caret does not overwrite the following pageBlock.
    editor.commands.insertContent('typed');
    expect(editor.getJSON().content?.[1]).toMatchObject({
      type: 'paragraph',
      content: [{ type: 'text', text: 'typed' }]
    });
    expect(editor.getJSON().content?.[2]).toMatchObject({
      type: 'pageBlock',
      attrs: { pageId: 'existing-child' }
    });
    editor.destroy();
  });
});
