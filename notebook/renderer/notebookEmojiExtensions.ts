import { Extension, type AnyExtension, type Editor, type Range } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import type { EditorState } from '@tiptap/pm/state';
import { PluginKey } from '@tiptap/pm/state';
import { ReactRenderer } from '@tiptap/react';
import Suggestion from '@tiptap/suggestion';
import type { NotebookEditorExtensionsOptions } from '@ext/notebook/renderer/notebookEditorExtensions';
import {
  EMOJI_SUGGESTION_QUERY_RE,
  applySkinTone,
  getStoredRecentEmojis,
  getStoredSkinTone,
  loadEmojiCatalog,
  recordRecentEmoji,
  searchEmojis,
  type EmojiEntry
} from '@ext/notebook/renderer/emojiCatalog';
import {
  EmojiSuggestionMenu,
  type EmojiSuggestionMenuHandle
} from '@ext/notebook/renderer/EmojiSuggestionMenu';

export { loadEmojiCatalog };

export const EMOJI_SUGGESTION_PLUGIN_KEY = new PluginKey('notebookEmojiSuggestion');

interface NotebookEmojiStorage {
  onOpenEmojiPicker?: (anchorRect: DOMRect, range?: { from: number; to: number }) => void;
}

/** Read the emoji picker trigger callback stored on the TipTap editor instance. */
export function getNotebookEmojiStorage(editor: Editor): NotebookEmojiStorage {
  const storage = editor.storage as unknown as Record<string, NotebookEmojiStorage | undefined>;
  return storage.notebookEmoji ?? {};
}

/** Whether the inline `:` emoji suggestion popup is currently open. */
export function isEmojiSuggestionActive(editor: {
  state: Parameters<typeof EMOJI_SUGGESTION_PLUGIN_KEY.getState>[0];
}): boolean {
  const suggestionState = EMOJI_SUGGESTION_PLUGIN_KEY.getState(editor.state) as
    { active?: boolean } | undefined;
  return Boolean(suggestionState?.active);
}

function hasValidPrecedingBoundary(state: EditorState, range: Range): boolean {
  const $from = state.doc.resolve(range.from);
  if ($from.parent.type.spec.code) return false;
  if ($from.marks().some(mark => mark.type.name === 'code')) return false;
  if ($from.parentOffset === 0) return true;

  const prevNode = $from.nodeBefore;
  if (!prevNode) return false;
  if (prevNode.isText) {
    const prevChar = prevNode.text?.slice(-1) ?? '';
    return /\s/.test(prevChar);
  }
  return prevNode.type.name === 'hardBreak';
}

function positionSuggestionElement(el: HTMLElement, x: number, y: number): void {
  const rect = el.getBoundingClientRect();
  const width = rect.width > 0 ? rect.width : 280;
  const height = rect.height > 0 ? rect.height : 220;
  const margin = 8;
  const maxLeft = Math.max(margin, window.innerWidth - width - margin);
  const maxTop = Math.max(margin, window.innerHeight - height - margin);
  const left = Math.min(Math.max(margin, x), maxLeft);
  const top = Math.min(Math.max(margin, y), maxTop);

  el.style.position = 'fixed';
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  el.style.visibility = '';
}

function createEmojiEditorExtension(options: NotebookEditorExtensionsOptions): Extension {
  return Extension.create({
    name: 'notebookEmoji',
    addStorage(): NotebookEmojiStorage {
      return {
        onOpenEmojiPicker: options.onOpenEmojiPicker
      };
    },
    addProseMirrorPlugins() {
      return [
        Suggestion<EmojiEntry, EmojiEntry>({
          pluginKey: EMOJI_SUGGESTION_PLUGIN_KEY,
          editor: this.editor,
          char: ':',
          allowSpaces: false,
          allowToIncludeChar: false,
          allowedPrefixes: [' ', '\t', '\n'],
          placement: 'bottom-start',
          offset: { mainAxis: 4, crossAxis: 0 },
          flip: true,
          floatingUi: { strategy: 'fixed' },
          allow: ({ editor, state, range }) => {
            if (!editor.isEditable || editor.view.composing) return false;
            if (editor.isActive('codeBlock') || editor.isActive('code')) return false;
            return hasValidPrecedingBoundary(state, range);
          },
          shouldShow: ({ editor, query }) =>
            !editor.view.composing && EMOJI_SUGGESTION_QUERY_RE.test(query),
          items: async ({ query, signal }) => {
            const catalog = await loadEmojiCatalog();
            if (signal.aborted) return [];
            return searchEmojis(catalog, query, {
              recentEmojis: getStoredRecentEmojis(),
              limit: 10
            });
          },
          command: ({ editor, range, props: item }) => {
            const resolvedEmoji = applySkinTone(item.emoji, getStoredSkinTone());
            editor
              .chain()
              .focus()
              .command(({ tr }) => {
                closeHistory(tr);
                tr.insertText(resolvedEmoji, range.from, range.to).setMeta('isolateHistory', true);
                return true;
              })
              .run();
            recordRecentEmoji(resolvedEmoji);
          },
          render: () => {
            let renderer: ReactRenderer<EmojiSuggestionMenuHandle> | null = null;
            let unmount: (() => void) | null = null;

            return {
              onStart: props => {
                renderer = new ReactRenderer(EmojiSuggestionMenu, {
                  props: {
                    items: props.items,
                    query: props.query,
                    loading: props.loading,
                    skinTone: getStoredSkinTone(),
                    command: props.command
                  },
                  editor: props.editor
                });
                renderer.element.style.zIndex = '9999';
                renderer.element.style.position = 'fixed';
                renderer.element.style.visibility = 'hidden';
                unmount = props.mount(renderer.element, {
                  onPosition: ({ x, y }) => {
                    if (renderer) positionSuggestionElement(renderer.element, x, y);
                  }
                });
              },
              onUpdate: props => {
                renderer?.updateProps({
                  items: props.items,
                  query: props.query,
                  loading: props.loading,
                  skinTone: getStoredSkinTone(),
                  command: props.command
                });
              },
              onKeyDown: props => {
                if (
                  props.event.isComposing ||
                  props.event.keyCode === 229 ||
                  props.view.composing
                ) {
                  return false;
                }
                return renderer?.ref?.onKeyDown(props) ?? false;
              },
              onExit: () => {
                unmount?.();
                unmount = null;
                renderer?.destroy();
                renderer = null;
              }
            };
          }
        })
      ];
    }
  });
}

/** Emoji editor extensions seam: `:` inline autocomplete + `/emoji` picker storage. */
export function createNotebookEmojiExtensions(
  options: NotebookEditorExtensionsOptions
): AnyExtension[] {
  return [createEmojiEditorExtension(options)];
}
