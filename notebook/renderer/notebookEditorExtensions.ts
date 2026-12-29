import { Extension, InputRule, type AnyExtension, type Editor } from '@tiptap/core';
import NodeRange from '@tiptap/extension-node-range';
import { Placeholder } from '@tiptap/extensions';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { closeHistory } from '@tiptap/pm/history';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { ReactRenderer } from '@tiptap/react';
import Suggestion from '@tiptap/suggestion';
import {
  isAllowedNotebookLinkUri,
  notebookSchemaExtensions
} from '@ext/notebook/renderer/notebookSchema';
import { ExtensionBlockNode } from '@ext/notebook/renderer/extensionBlockNode';
import { createMarkdownPasteExtension } from '@ext/notebook/renderer/markdownPaste';
import { createNotebookColorEditorExtensions } from '@ext/notebook/renderer/notebookColorEditorExtensions';
import {
  createNotebookEmojiExtensions,
  isEmojiSuggestionActive
} from '@ext/notebook/renderer/notebookEmojiExtensions';
import {
  configurePageBlockNode,
  createNotebookPageExtensions
} from '@ext/notebook/renderer/notebookPageExtensions';
import {
  isPageRefNodeTypeName,
  type PageBlockNode,
  type ChildPageMeta,
  type CreateChildPageResult,
  type OpenPageOptions
} from '@ext/notebook/renderer/pageBlockNode';
import {
  SLASH_COMMANDS,
  SlashMenu,
  filterSlashCommands,
  type SlashCommandItem,
  type SlashMenuHandle
} from '@ext/notebook/renderer/SlashMenu';

export type { ChildPageMeta, CreateChildPageResult, OpenPageOptions };

export interface NotebookEditorExtensionsOptions {
  /** Called when the user presses Backspace at the very start of the body (or ArrowUp at top). */
  onMoveFocusToTitle?: () => void;
  /** Called when the user presses Escape in the editor (with no popup open) to reach the block gutter / leave the editor. */
  onEscapeEditor?: () => void;
  /** Called when the user Ctrl/Cmd+Clicks an allowed http/https/mailto link. */
  onOpenExternalLink?: (href: string) => void;
  /** Called by `/page` or block `+` menu to create a child notebook page. */
  onCreateChildPage?: () => Promise<CreateChildPageResult | null>;
  /** Called right after the `pageBlock` is inserted into the parent editor. */
  onAfterCreateChildPage?: (pageId: string) => void;
  /** Called when creating a child page fails. */
  onCreateChildPageError?: (message: string) => void;
  /** Called when a child page was created after the parent editor was destroyed/uneditable. */
  onOrphanedChildPage?: (created: CreateChildPageResult) => void;
  /** Whether creating child pages is allowed in this tab (`false` for `.dnb` file tabs). */
  canCreateChildPage?: boolean;
  /** Reason shown when creating child pages is disabled (e.g. `.dnb` file tabs). */
  createChildPageDisabledReason?: string;
  /** Called when the user opens a child page block (click, Ctrl/Cmd+click, or Enter). */
  onOpenChildPage?: (pageId: string, options?: OpenPageOptions) => void;
  /** Called when the user opens a non-parent page link block (click, Ctrl/Cmd+click, or Enter). */
  onOpenPageLink?: (pageId: string, options?: OpenPageOptions) => void;
  /** Called by `/link` to open the searchable page-link picker anchored to the caret. */
  onOpenPageLinkPicker?: (
    anchorRect: DOMRect,
    range?: { from: number; to: number },
    doc?: ProseMirrorNode
  ) => void;
  /** Resolves live child page title/missing status for a `pageBlock` or `pageLink`. */
  resolveChildPageMeta?: (pageId: string) => ChildPageMeta | undefined;
  /** Returns the current cloud document ID for cycle-safe paste/drop checks. */
  getCurrentDocId?: () => string | undefined;
  /** Called when a paste or drop of a `pageBlock` is blocked (cycle or table). */
  onBlockedPagePaste?: (message: string) => void;
  /** Called by `/emoji` to open the emoji picker anchored to the caret/command range. */
  onOpenEmojiPicker?: (anchorRect: DOMRect, range?: { from: number; to: number }) => void;
}

const SLASH_PLUGIN_KEY = new PluginKey('notebookSlashCommand');
const EXTERNAL_PROTOCOLS = /^(https?|mailto):/i;

/**
 * Allows typing `- [ ] ` or `- [x] ` sequentially: `BulletList` handles `- ` first,
 * and this rule converts that `listItem` into a `taskList > taskItem` when `[ ] ` is typed. In a task it sets the box.
 */
const NotebookTaskListShortcut = Extension.create({
  name: 'notebookTaskListShortcut',
  addInputRules() {
    return [
      new InputRule({
        find: /^\[([ xX]?)\]\s$/,
        handler: ({ state, range, match, chain }) => {
          const $from = state.doc.resolve(range.from);
          const checked = (match[1] ?? '').toLowerCase() === 'x';
          if ($from.depth >= 3 && $from.node($from.depth - 1).type.name === 'taskItem') {
            chain().deleteRange(range).updateAttributes('taskItem', { checked }).run();
            return;
          }
          const inBulletListItem =
            $from.depth >= 3 &&
            $from.node($from.depth - 1).type.name === 'listItem' &&
            $from.node($from.depth - 2).type.name === 'bulletList';
          if (!inBulletListItem) return;

          chain()
            .deleteRange(range)
            .toggleTaskList()
            .updateAttributes('taskItem', { checked })
            .run();
        }
      })
    ];
  }
});

function createSlashCommandExtension(): Extension {
  return Extension.create({
    name: 'notebookSlashCommand',
    addProseMirrorPlugins() {
      return [
        Suggestion<SlashCommandItem, SlashCommandItem>({
          pluginKey: SLASH_PLUGIN_KEY,
          editor: this.editor,
          char: '/',
          allowedPrefixes: [' '],
          allowSpaces: true,
          initialItems: SLASH_COMMANDS,
          allow: ({ editor }) =>
            editor.isEditable && !editor.isActive('codeBlock') && !editor.view.composing,
          shouldShow: ({ editor, query }) =>
            !query.startsWith(' ') &&
            (!query.includes(' ') || filterSlashCommands(query, editor).length > 0),
          items: ({ query, editor }) => filterSlashCommands(query, editor),
          command: ({ editor, range, props: item }) => {
            item.command(editor, range);
          },
          render: () => {
            let renderer: ReactRenderer<SlashMenuHandle> | null = null;
            let unmount: (() => void) | null = null;

            return {
              onStart: props => {
                renderer = new ReactRenderer(SlashMenu, {
                  props: { items: props.items, command: props.command },
                  editor: props.editor
                });
                // ReactRenderer's wrapper element is the positioned Floating UI container; z-index on a static child is ignored.
                renderer.element.style.zIndex = '9999';
                unmount = props.mount(renderer.element);
              },
              onUpdate: props => {
                renderer?.updateProps({ items: props.items, command: props.command });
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

function isSuggestionPopupActive(editor: {
  state: Parameters<typeof SLASH_PLUGIN_KEY.getState>[0];
}): boolean {
  const slashState = SLASH_PLUGIN_KEY.getState(editor.state) as { active?: boolean } | undefined;
  return Boolean(slashState?.active) || isEmojiSuggestionActive(editor);
}

function createKeyboardNavigationExtension(
  onMoveFocusToTitle?: () => void,
  onEscapeEditor?: () => void
): Extension {
  return Extension.create({
    name: 'notebookTitleBoundaryNavigation',
    addKeyboardShortcuts() {
      return {
        Backspace: ({ editor }) => {
          const { selection } = editor.state;
          if (!selection.empty) return false;
          const { $from } = selection;
          // Unwrap any heading at offset 0 to a paragraph first (Notion behaviour); a second Backspace on block 0 moves to title.
          if ($from.parent.type.name === 'heading' && $from.parentOffset === 0) {
            return editor.commands.setParagraph();
          }
          if (!onMoveFocusToTitle || isSuggestionPopupActive(editor)) return false;
          if (
            $from.depth === 1 &&
            $from.index(0) === 0 &&
            $from.parentOffset === 0 &&
            $from.parent.type.name === 'paragraph'
          ) {
            onMoveFocusToTitle();
            return true;
          }
          return false;
        },
        ArrowUp: ({ editor }) => {
          if (!onMoveFocusToTitle || isSuggestionPopupActive(editor)) return false;
          const { selection } = editor.state;
          if (!selection.empty) return false;
          const { $from } = selection;
          if ($from.depth === 1 && $from.index(0) === 0 && editor.view.endOfTextblock('up')) {
            onMoveFocusToTitle();
            return true;
          }
          return false;
        },
        Escape: ({ editor }) => {
          if (!onEscapeEditor || isSuggestionPopupActive(editor)) return false;
          onEscapeEditor();
          return true;
        },
        'Mod-Shift-s': ({ editor }) => editor.commands.toggleStrike(),
        'Mod-Shift-S': ({ editor }) => editor.commands.toggleStrike(),
        'Mod-Shift-x': ({ editor }) => editor.commands.toggleStrike(),
        'Mod-Shift-X': ({ editor }) => editor.commands.toggleStrike()
      };
    }
  });
}

/**
 * Low-priority Tab/Shift-Tab fallback so normal blocks (and non-indentable list items /
 * first table cells) never eject the caret out of the editor. Code blocks, lists, and
 * tables run at default priority (100) ahead of this extension; Escape leaves the editor
 * to the block gutter where Tab navigates `+`, grip, and outside controls.
 */
const NotebookTabBoundary = Extension.create({
  name: 'notebookTabBoundary',
  priority: 10,
  addKeyboardShortcuts() {
    return {
      Tab: () => true,
      'Shift-Tab': () => true
    };
  }
});

function createLinkClickExtension(onOpenExternalLink?: (href: string) => void): Extension {
  return Extension.create({
    name: 'notebookLinkClickHandler',
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: new PluginKey('notebookLinkClickHandler'),
          props: {
            handleDOMEvents: {
              click: (_view, event) => {
                const target = event.target;
                if (!(target instanceof Element)) return false;
                const anchor = target.closest('a');
                if (!anchor) return false;

                const href = anchor.getAttribute('href');
                if (!href) return false;

                // Never navigate the Electron window on an in-editor anchor click.
                event.preventDefault();

                if (event.ctrlKey || event.metaKey) {
                  if (isAllowedNotebookLinkUri(href) && EXTERNAL_PROTOCOLS.test(href.trim())) {
                    onOpenExternalLink?.(href);
                  }
                  return true;
                }

                // Plain click places the caret inside the link text for editing.
                return false;
              }
            }
          }
        })
      ];
    }
  });
}

/**
 * The drag-handle plugin hides the block gutter as soon as the pointer leaves the editor text.
 * Returning true here (this runs before that plugin) keeps it up when the pointer is heading to
 * the gutter on the left, or onto a table control that sits between a table and the gutter.
 */
const NotebookGutterHoverGuard = Extension.create({
  name: 'notebookGutterHoverGuard',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('notebookGutterHoverGuard'),
        props: {
          handleDOMEvents: {
            mouseleave: (view, event) => {
              const next = event.relatedTarget;
              if (next instanceof Element && next.closest('[data-notebook-table-control="true"]')) {
                return true;
              }
              const rect = view.dom.getBoundingClientRect();
              return rect.width > 0 && event.clientX <= rect.left + 1;
            }
          }
        }
      })
    ];
  }
});

function isIsolatedBlockHistoryTx(tr: {
  docChanged: boolean;
  getMeta: (key: string) => unknown;
}): boolean {
  return (
    tr.docChanged && (tr.getMeta('uiEvent') === 'drop' || tr.getMeta('isolateHistory') === true)
  );
}

/**
 * Ensures drag-and-drop moves and toolbar Turn-into actions form their own undo group
 * instead of merging with typing/pasting within ProseMirror's 500 ms `newGroupDelay`.
 */
const NotebookBlockHistoryBoundary = Extension.create({
  name: 'notebookBlockHistoryBoundary',
  priority: 1000,
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('notebookBlockHistoryBoundary'),
        filterTransaction(tr) {
          if (isIsolatedBlockHistoryTx(tr)) {
            closeHistory(tr);
          }
          return true;
        },
        appendTransaction(transactions, _oldState, newState) {
          if (transactions.some(isIsolatedBlockHistoryTx)) {
            return closeHistory(newState.tr).setMeta('skipTrailingNode', true);
          }
          return null;
        }
      })
    ];
  }
});

/**
 * Append an empty paragraph at the end of the document and focus it when the document currently
 * ends in a non-paragraph block (e.g. codeBlock or table). Returns false if not applicable.
 */
export function appendTrailingParagraphAndFocus(editor: Editor): boolean {
  if (!editor.isEditable || editor.isDestroyed) return false;
  return insertTrailingParagraphAtEnd(editor.view);
}

function insertTrailingParagraphAtEnd(view: EditorView): boolean {
  if (!view.editable) return false;
  const { state } = view;
  const { lastChild } = state.doc;
  if (!lastChild || lastChild.type.name === 'paragraph') return false;

  const paragraphType = state.schema.nodes.paragraph;
  if (!paragraphType) return false;

  const insertPos = state.doc.content.size;
  const tr = state.tr.insert(insertPos, paragraphType.create());
  const $pos = tr.doc.resolve(insertPos + 1);
  tr.setSelection(TextSelection.near($pos));
  view.dispatch(tr.scrollIntoView());
  view.focus();
  return true;
}

function createTrailingParagraphClickExtension(): Extension {
  return Extension.create({
    name: 'notebookTrailingParagraphClick',
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: new PluginKey('notebookTrailingParagraphClick'),
          props: {
            handleDOMEvents: {
              mousedown: (view, event) => {
                if (event.button !== 0 || !view.editable) return false;
                const { lastChild } = view.state.doc;
                if (!lastChild || lastChild.type.name === 'paragraph') return false;

                const lastChildPos = view.state.doc.content.size - lastChild.nodeSize;
                const lastChildDom = view.nodeDOM(lastChildPos);
                if (!(lastChildDom instanceof Element)) return false;

                const rect = lastChildDom.getBoundingClientRect();
                if ((rect.height <= 0 && rect.bottom <= 0) || event.clientY <= rect.bottom) {
                  return false;
                }

                event.preventDefault();
                return insertTrailingParagraphAtEnd(view);
              }
            }
          }
        })
      ];
    }
  });
}

/**
 * Build the complete WP2 TipTap v3 extension list on top of the frozen `notebookSchemaExtensions`.
 */
export function createNotebookEditorExtensions(
  options: NotebookEditorExtensionsOptions = {}
): AnyExtension[] {
  const schemaExtensions = notebookSchemaExtensions.map(ext =>
    isPageRefNodeTypeName(ext.name)
      ? configurePageBlockNode(ext as typeof PageBlockNode, options)
      : ext
  );

  return [
    ...schemaExtensions,
    ExtensionBlockNode,
    NodeRange,
    Placeholder.configure({
      placeholder: ({ node }) =>
        node.type.name === 'heading'
          ? `Heading ${String(node.attrs.level ?? '')}`.trim()
          : "Type '/' for commands, or write Markdown…"
    }),
    NotebookTaskListShortcut,
    createSlashCommandExtension(),
    createMarkdownPasteExtension(),
    createKeyboardNavigationExtension(options.onMoveFocusToTitle, options.onEscapeEditor),
    NotebookTabBoundary,
    NotebookBlockHistoryBoundary,
    NotebookGutterHoverGuard,
    createTrailingParagraphClickExtension(),
    createLinkClickExtension(options.onOpenExternalLink),
    ...createNotebookColorEditorExtensions(options),
    ...createNotebookEmojiExtensions(options),
    ...createNotebookPageExtensions(options)
  ];
}
