// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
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
import { EmojiPicker } from '@ext/notebook/renderer/EmojiPicker';
import { NotebookTitleInput } from '@ext/notebook/renderer/NotebookTitleInput';
import {
  RECENT_EMOJIS_STORAGE_KEY,
  SKIN_TONE_STORAGE_KEY,
  recordRecentEmoji,
  resetEmojiCatalogCacheForTests,
  setStoredSkinTone
} from '@ext/notebook/renderer/emojiCatalog';
import { createNotebookEditorExtensions } from '@ext/notebook/renderer/notebookEditorExtensions';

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
  localStorage.clear();
  resetEmojiCatalogCacheForTests();
  vi.clearAllMocks();
  if (typeof Range !== 'undefined') {
    if (!Range.prototype.getClientRects) {
      Range.prototype.getClientRects = () =>
        ({
          length: 1,
          item: () => new DOMRect(40, 60, 12, 18),
          0: new DOMRect(40, 60, 12, 18),
          [Symbol.iterator]: function* () {
            yield new DOMRect(40, 60, 12, 18);
          }
        }) as unknown as DOMRectList;
    }
    if (!Range.prototype.getBoundingClientRect) {
      Range.prototype.getBoundingClientRect = () => new DOMRect(40, 60, 12, 18);
    }
  }
});

afterEach(() => {
  cleanup();
});

describe('EmojiPicker — StrictMode, search, skin tone, recents, keyboard & IME', () => {
  it('loads catalog cleanly under StrictMode, searches, applies skin tone, and guards IME Enter', async () => {
    recordRecentEmoji('🔥');
    const onSelect = vi.fn();
    const onClose = vi.fn();

    render(
      <StrictMode>
        <EmojiPicker
          anchorRect={new DOMRect(100, 100, 10, 18)}
          onSelect={onSelect}
          onClose={onClose}
        />
      </StrictMode>
    );

    const searchInput = (await screen.findByTestId('emoji-picker-search')) as HTMLInputElement;
    await screen.findByTestId('emoji-category-tab-recent');
    await waitFor(() => {
      expect(screen.getByTestId('emoji-picker-grid').textContent).toContain('🔥');
    });

    // Switch skin tone to medium-dark and verify persistence + immediate grid update
    fireEvent.click(screen.getByTestId('emoji-skin-tone-trigger'));
    fireEvent.click(screen.getByTestId('emoji-skin-tone-medium-dark'));
    expect(localStorage.getItem(SKIN_TONE_STORAGE_KEY)).toBe('medium-dark');

    // Search for thumbsup and guard IME Enter before confirming
    fireEvent.change(searchInput, { target: { value: 'thumbsup' } });
    await waitFor(() => {
      expect(screen.getByTestId('emoji-tile-+1').textContent).toBe('👍🏾');
    });

    fireEvent.keyDown(searchInput, { key: 'Enter', isComposing: true });
    expect(onSelect).not.toHaveBeenCalled();

    fireEvent.keyDown(searchInput, { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledWith('👍🏾');

    // Escape calls onClose(true) to restore editor focus; outside click calls onClose(false)
    fireEvent.keyDown(searchInput, { key: 'Escape' });
    expect(onClose).toHaveBeenLastCalledWith(true);

    fireEvent.pointerDown(document.body);
    expect(onClose).toHaveBeenLastCalledWith(false);
  }, 15_000);

  it('closes on Escape from category tabs/tiles and exposes aria-activedescendant and group roles', async () => {
    const onClose = vi.fn();
    render(
      <EmojiPicker
        anchorRect={new DOMRect(100, 100, 10, 18)}
        onSelect={vi.fn()}
        onClose={onClose}
      />
    );

    const searchInput = (await screen.findByTestId('emoji-picker-search')) as HTMLInputElement;
    const grid = screen.getByTestId('emoji-picker-grid');
    await screen.findByTestId('emoji-tile-grinning');

    const listboxId = grid.getAttribute('id');
    expect(listboxId).toBeTruthy();
    expect(searchInput.getAttribute('aria-controls')).toBe(listboxId);

    const activeDescendantId = searchInput.getAttribute('aria-activedescendant');
    expect(activeDescendantId).toBeTruthy();
    const activeOption = document.getElementById(activeDescendantId!);
    expect(activeOption?.getAttribute('role')).toBe('option');
    expect(activeOption?.getAttribute('aria-selected')).toBe('true');

    // Section wrappers inside listbox use role="group" with aria-labelledby
    const groups = grid.querySelectorAll('[role="group"]');
    expect(groups.length).toBeGreaterThan(0);
    for (const group of groups) {
      const labelId = group.getAttribute('aria-labelledby');
      expect(labelId && document.getElementById(labelId)?.textContent).toBeTruthy();
    }

    // Escape pressed while focus is on a category tab or emoji tile still closes the picker
    const animalsTab = screen.getByTestId('emoji-category-tab-animals');
    animalsTab.focus();
    fireEvent.keyDown(animalsTab, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledWith(true);
  }, 15_000);
});

describe('NotebookTitleInput — IME composition & multi-codepoint emoji', () => {
  it('ignores Enter/ArrowDown during IME composition and commits final emoji title on compositionEnd', () => {
    const onTitleChange = vi.fn();
    const onEnterToBody = vi.fn();

    render(
      <NotebookTitleInput
        title="Notes"
        onTitleChange={onTitleChange}
        onEnterToBody={onEnterToBody}
      />
    );

    const input = screen.getByTestId('notebook-title-input') as HTMLTextAreaElement;
    input.focus();

    // Start IME composition
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: 'Notes nihon' } });
    expect(onTitleChange).not.toHaveBeenCalled();

    // Enter during composition must NOT jump to body
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(input, { key: 'ArrowDown', isComposing: true });
    expect(onEnterToBody).not.toHaveBeenCalled();

    // Commit IME text + multi-codepoint emoji
    fireEvent.change(input, { target: { value: 'Notes 日本 👨‍👩‍👧‍👦 👍🏾' } });
    fireEvent.compositionEnd(input);
    expect(onTitleChange).toHaveBeenCalledWith('Notes 日本 👨‍👩‍👧‍👦 👍🏾');

    // Normal Enter outside IME jumps to body
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onEnterToBody).toHaveBeenCalledTimes(1);
  });
});

describe('Notebook inline : suggestions & /emoji slash command', () => {
  function EmojiEditorHarness({
    onReady,
    onOpenEmojiPicker
  }: {
    onReady: (ed: Editor) => void;
    onOpenEmojiPicker?: (rect: DOMRect, range?: { from: number; to: number }) => void;
  }) {
    const ed = useEditor({
      immediatelyRender: false,
      extensions: createNotebookEditorExtensions({ onOpenEmojiPicker }),
      content: { type: 'doc', content: [{ type: 'paragraph' }] },
      onCreate: ({ editor: created }) => onReady(created)
    });
    return <EditorContent editor={ed} />;
  }

  it('requires 2+ name chars after start/whitespace, inserts plain Unicode in 1 undo step, leaves text on Esc, and blocks code/IME/prose colons', async () => {
    let ed: Editor | null = null;
    render(<EmojiEditorHarness onReady={created => (ed = created)} />);
    await waitFor(() => expect(ed).not.toBeNull());
    const editor = ed!;
    editor.commands.focus();

    // 0 or 1 char after `:` must NOT open suggestions
    await act(async () => {
      typeIntoEditor(editor, ':f');
      await new Promise(r => setTimeout(r, 30));
    });
    expect(screen.queryByTestId('notebook-emoji-suggestion-menu')).toBeNull();

    // 2nd name char (`:fi`) opens suggestions and loads catalog; `:fir` ranks 🔥 first
    await act(async () => {
      typeIntoEditor(editor, 'i');
      await new Promise(r => setTimeout(r, 50));
    });
    const menu = await screen.findByTestId('notebook-emoji-suggestion-menu');
    expect(menu).toBeDefined();

    await act(async () => {
      typeIntoEditor(editor, 'r');
      await new Promise(r => setTimeout(r, 30));
    });
    await screen.findByTestId('emoji-suggestion-fire');

    // Pressing Enter inserts 🔥 in 1 undo step and records recent
    await act(async () => {
      dispatchKey(editor.view.dom, 'Enter');
      await new Promise(r => setTimeout(r, 20));
    });
    expect(editor.state.doc.textContent).toBe('🔥');
    expect(JSON.stringify(editor.getJSON())).not.toContain('"type":"emoji"');
    expect(JSON.parse(localStorage.getItem(RECENT_EMOJIS_STORAGE_KEY) ?? '[]')).toContain('🔥');
    expect(screen.queryByTestId('notebook-emoji-suggestion-menu')).toBeNull();

    // Undo in 1 step restores `:fir`
    await act(async () => {
      dispatchKey(editor.view.dom, 'z', { ctrlKey: true });
      await new Promise(r => setTimeout(r, 20));
    });
    expect(editor.state.doc.textContent).toBe(':fir');
    await act(async () => {
      editor.commands.setContent({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '🔥' }] }]
      });
      editor.commands.focus('end');
    });

    // Esc dismisses and leaves literal text untouched
    await act(async () => {
      typeIntoEditor(editor, ' :ro');
      await new Promise(r => setTimeout(r, 40));
    });
    await screen.findByTestId('notebook-emoji-suggestion-menu');
    await act(async () => {
      dispatchKey(editor.view.dom, 'Escape');
      await new Promise(r => setTimeout(r, 20));
    });
    expect(screen.queryByTestId('notebook-emoji-suggestion-menu')).toBeNull();
    expect(editor.state.doc.textContent).toBe('🔥 :ro');

    // Time/prose colons like `10:30` and bold-adjacent `bold:fire` do NOT open
    await act(async () => {
      typeIntoEditor(editor, ' 10:30');
      await new Promise(r => setTimeout(r, 30));
    });
    expect(screen.queryByTestId('notebook-emoji-suggestion-menu')).toBeNull();

    await act(async () => {
      editor.commands.setContent({
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'bold', marks: [{ type: 'bold' }] }]
          }
        ]
      });
      editor.commands.focus('end');
      editor.view.dispatch(editor.state.tr.removeStoredMark(editor.schema.marks.bold));
      typeIntoEditor(editor, ':fire');
      await new Promise(r => setTimeout(r, 30));
    });
    expect(screen.queryByTestId('notebook-emoji-suggestion-menu')).toBeNull();

    // Inside inline code mark, `:fire` does NOT open
    await act(async () => {
      editor.commands.setContent({
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'x', marks: [{ type: 'code' }] }]
          }
        ]
      });
      editor.commands.focus('end');
      typeIntoEditor(editor, ':fire');
      await new Promise(r => setTimeout(r, 30));
    });
    expect(screen.queryByTestId('notebook-emoji-suggestion-menu')).toBeNull();

    // Inside codeBlock, `:fire` does NOT open
    await act(async () => {
      editor.commands.setContent({
        type: 'doc',
        content: [{ type: 'codeBlock' }]
      });
      editor.commands.focus('start');
      typeIntoEditor(editor, ':fire');
      await new Promise(r => setTimeout(r, 30));
    });
    expect(screen.queryByTestId('notebook-emoji-suggestion-menu')).toBeNull();

    // During IME composition (`view.composing = true`), `:fire` does NOT open
    await act(async () => {
      editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph' }] });
      editor.commands.focus('start');
      Object.defineProperty(editor.view, 'composing', { value: true, configurable: true });
      typeIntoEditor(editor, ':fire');
      await new Promise(r => setTimeout(r, 30));
    });
    expect(screen.queryByTestId('notebook-emoji-suggestion-menu')).toBeNull();
    Object.defineProperty(editor.view, 'composing', { value: false, configurable: true });
  });

  it('applies stored skin tone on : suggestion insert and opens picker on /emoji', async () => {
    setStoredSkinTone('medium-dark');
    const onOpenEmojiPicker = vi.fn();
    let ed: Editor | null = null;
    render(
      <EmojiEditorHarness
        onReady={created => (ed = created)}
        onOpenEmojiPicker={onOpenEmojiPicker}
      />
    );
    await waitFor(() => expect(ed).not.toBeNull());
    const editor = ed!;
    editor.commands.focus();

    await act(async () => {
      typeIntoEditor(editor, ':thumbsup');
      await new Promise(r => setTimeout(r, 50));
    });
    await screen.findByTestId('emoji-suggestion-+1');
    await act(async () => {
      dispatchKey(editor.view.dom, 'Enter');
      await new Promise(r => setTimeout(r, 20));
    });
    expect(editor.state.doc.textContent).toBe('👍🏾');

    // Slash command `/emoji` deletes `/emoji` and invokes onOpenEmojiPicker
    await act(async () => {
      editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph' }] });
      editor.commands.focus('start');
      typeIntoEditor(editor, '/emoj');
      await new Promise(r => setTimeout(r, 30));
    });
    expect(await screen.findByTestId('slash-item-emoji')).toBeDefined();
    await act(async () => {
      dispatchKey(editor.view.dom, 'Enter');
      await new Promise(r => setTimeout(r, 20));
    });
    expect(onOpenEmojiPicker).toHaveBeenCalledTimes(1);
    expect(editor.state.doc.textContent).toBe('');
  });
});
