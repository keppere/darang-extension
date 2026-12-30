import { Extension, type AnyExtension } from '@tiptap/core';
import type { Fragment, Node as ProseMirrorNode, Slice } from '@tiptap/pm/model';
import { NodeSelection, Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { ReactNodeViewRenderer } from '@tiptap/react';
import { getHostCloudDocuments, getHostTabs } from '@host/renderer/cloudDocuments';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';
import { PageBlockView } from '@ext/notebook/renderer/PageBlockView';
import type { NotebookEditorExtensionsOptions } from '@ext/notebook/renderer/notebookEditorExtensions';
import {
  isPageRefNodeTypeName,
  type CreateChildPageResult,
  type PageBlockNode,
  type PageBlockNodeOptions
} from '@ext/notebook/renderer/pageBlockNode';
import { buildNotebookPageGraph, wouldCreatePageCycle } from '@ext/notebook/renderer/notebookPages';
import type { ProseMirrorDoc } from '@ext/notebook/shared/notebookTypes';
import { isNotebookHostTab, notebookTabDocId } from '@ext/notebook/renderer/notebookTabRef';

export interface ExtendedPageBlockOptions extends PageBlockNodeOptions {
  canCreateChildPage?: boolean;
  createChildPageDisabledReason?: string;
  onAfterCreateChildPage?: (pageId: string) => void;
  onCreateChildPageError?: (message: string) => void;
  onOrphanedChildPage?: (created: CreateChildPageResult) => void;
  onOpenPageLinkPicker?: (
    anchorRect: DOMRect,
    range?: { from: number; to: number },
    doc?: ProseMirrorNode
  ) => void;
  getCurrentDocId?: () => string | undefined;
  onBlockedPagePaste?: (message: string) => void;
}

const PAGE_GUARD_PLUGIN_KEY = new PluginKey('notebookPagePlacementGuard');

/** An image as a file, or as HTML with the image written into it: only an image with a web address can be kept. */
function isImagePaste(clipboard: DataTransfer | null): boolean {
  if (!clipboard || clipboard.getData('text/plain').trim()) return false;
  return (
    [...clipboard.files].some(file => file.type.startsWith('image/')) ||
    /<img\b/i.test(clipboard.getData('text/html'))
  );
}

function isPageRefNode(node: ProseMirrorNode | null | undefined): boolean {
  return Boolean(node && isPageRefNodeTypeName(node.type.name));
}

function collectOpenDocs(): Map<string, ProseMirrorDoc> {
  const out = new Map<string, ProseMirrorDoc>();
  const tabs = getHostTabs();
  const notebooks = useNotebookStore.getState().notebooks;
  for (const tab of tabs) {
    if (!isNotebookHostTab(tab)) continue;
    const docId = notebookTabDocId(tab);
    if (!docId) continue;
    const nb = notebooks[tab.id];
    if (nb) out.set(docId, nb.doc);
  }
  return out;
}

function countPageBlocksInsideTables(doc: ProseMirrorNode): number {
  let count = 0;
  const walk = (node: ProseMirrorNode, inTable: boolean) => {
    const nextInTable =
      inTable ||
      node.type.name === 'table' ||
      node.type.name === 'tableCell' ||
      node.type.name === 'tableHeader';
    if (isPageRefNode(node) && nextInTable) {
      count += 1;
      return;
    }
    node.forEach(child => walk(child, nextInTable));
  };
  walk(doc, false);
  return count;
}

function docHasPageBlockInsideTable(doc: ProseMirrorNode): boolean {
  let found = false;
  const walk = (node: ProseMirrorNode, inTable: boolean) => {
    if (found) return;
    const nextInTable =
      inTable ||
      node.type.name === 'table' ||
      node.type.name === 'tableCell' ||
      node.type.name === 'tableHeader';
    if (isPageRefNode(node) && nextInTable) {
      found = true;
      return;
    }
    node.forEach(child => walk(child, nextInTable));
  };
  walk(doc, false);
  return found;
}

function isPosInsideTable(state: EditorState, pos: number): boolean {
  const clamped = Math.max(0, Math.min(pos, state.doc.content.size));
  const $pos = state.doc.resolve(clamped);
  for (let d = $pos.depth; d >= 1; d -= 1) {
    const name = $pos.node(d).type.name;
    if (name === 'table' || name === 'tableCell' || name === 'tableHeader') {
      return true;
    }
  }
  return false;
}

function inspectFragmentPageRefs(fragment: Fragment): {
  pageBlockIds: string[];
  pageLinkIds: string[];
} {
  const pageBlockIds: string[] = [];
  const pageLinkIds: string[] = [];
  fragment.descendants(node => {
    const id = typeof node.attrs.pageId === 'string' ? node.attrs.pageId : '';
    if (node.type.name === 'pageBlock' && id) {
      pageBlockIds.push(id);
    } else if (node.type.name === 'pageLink' && id) {
      pageLinkIds.push(id);
    }
  });
  return { pageBlockIds, pageLinkIds };
}

function pageBlockIdsCreateCycle(
  pageIds: readonly string[],
  currentDocId: string | undefined
): boolean {
  if (!currentDocId || pageIds.length === 0) return false;
  if (pageIds.includes(currentDocId)) return true;

  const graph = buildNotebookPageGraph(getHostCloudDocuments(), collectOpenDocs());
  return pageIds.some(id => wouldCreatePageCycle(id, currentDocId, graph));
}

function createPagePlacementGuardExtension(options: NotebookEditorExtensionsOptions): Extension {
  return Extension.create({
    name: 'notebookPagePlacementGuard',
    priority: 1000,
    addKeyboardShortcuts() {
      return {
        Enter: ({ editor }) => {
          const { selection } = editor.state;
          if (selection instanceof NodeSelection && isPageRefNode(selection.node)) {
            const pageId = String(selection.node.attrs.pageId ?? '');
            if (pageId) {
              if (selection.node.type.name === 'pageLink') {
                options.onOpenPageLink?.(pageId);
              } else {
                options.onOpenChildPage?.(pageId);
              }
            }
            return true;
          }
          return false;
        },
        'Mod-Enter': ({ editor }) => {
          const { selection } = editor.state;
          if (selection instanceof NodeSelection && isPageRefNode(selection.node)) {
            const pageId = String(selection.node.attrs.pageId ?? '');
            if (pageId) {
              if (selection.node.type.name === 'pageLink') {
                options.onOpenPageLink?.(pageId, { newTab: true });
              } else {
                options.onOpenChildPage?.(pageId, { newTab: true });
              }
            }
            return true;
          }
          return false;
        },
        Backspace: ({ editor }) => {
          const { selection, doc } = editor.state;
          if (!selection.empty || selection instanceof NodeSelection) return false;

          const { $from } = selection;
          if ($from.depth === 0 && isPageRefNode($from.nodeBefore)) {
            const pageBlockPos = $from.pos - $from.nodeBefore!.nodeSize;
            editor.view.dispatch(
              editor.state.tr.setSelection(NodeSelection.create(doc, pageBlockPos))
            );
            return true;
          }
          if (
            $from.depth === 1 &&
            $from.parentOffset === 0 &&
            $from.parent.type.name === 'paragraph' &&
            $from.index(0) > 0
          ) {
            const blockBefore = doc.child($from.index(0) - 1);
            if (isPageRefNode(blockBefore)) {
              const pageBlockPos = $from.before(1) - blockBefore.nodeSize;
              editor.view.dispatch(
                editor.state.tr.setSelection(NodeSelection.create(doc, pageBlockPos))
              );
              return true;
            }
          }
          return false;
        }
      };
    },
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: PAGE_GUARD_PLUGIN_KEY,
          filterTransaction: (tr, state) => {
            if (!tr.docChanged || tr.getMeta('externalDocSync')) return true;
            if (!docHasPageBlockInsideTable(state.doc)) {
              return !docHasPageBlockInsideTable(tr.doc);
            }
            return countPageBlocksInsideTables(tr.doc) <= countPageBlocksInsideTables(state.doc);
          },
          props: {
            handlePaste: (view, event, slice: Slice) => {
              if (slice.size === 0 && isImagePaste(event.clipboardData)) {
                options.onBlockedPagePaste?.(
                  'An image cannot be pasted. Type ![name](https://…) with its web address instead.'
                );
                return true;
              }
              const { pageBlockIds, pageLinkIds } = inspectFragmentPageRefs(slice.content);
              if (pageBlockIds.length === 0 && pageLinkIds.length === 0) return false;

              if (isPosInsideTable(view.state, view.state.selection.from)) {
                options.onBlockedPagePaste?.(
                  pageBlockIds.length > 0
                    ? 'Subpages cannot be pasted inside a table.'
                    : 'Page links cannot be pasted inside a table.'
                );
                return true;
              }

              const currentDocId = options.getCurrentDocId?.();
              if (pageBlockIdsCreateCycle(pageBlockIds, currentDocId)) {
                options.onBlockedPagePaste?.('A page cannot be pasted into itself or a subpage.');
                return true;
              }
              if (currentDocId && pageLinkIds.includes(currentDocId)) {
                options.onBlockedPagePaste?.('A page cannot link to itself.');
                return true;
              }

              return false;
            },
            handleDrop: (view, event, slice: Slice, moved: boolean) => {
              const { pageBlockIds, pageLinkIds } = inspectFragmentPageRefs(slice.content);
              if (pageBlockIds.length === 0 && pageLinkIds.length === 0) return false;

              const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
              if (coords && isPosInsideTable(view.state, coords.pos)) {
                options.onBlockedPagePaste?.(
                  pageBlockIds.length > 0
                    ? 'Subpages cannot be placed inside a table.'
                    : 'Page links cannot be placed inside a table.'
                );
                return true;
              }

              const currentDocId = options.getCurrentDocId?.();
              if (!moved && pageBlockIdsCreateCycle(pageBlockIds, currentDocId)) {
                options.onBlockedPagePaste?.('A page cannot be pasted into itself or a subpage.');
                return true;
              }
              if (!moved && currentDocId && pageLinkIds.includes(currentDocId)) {
                options.onBlockedPagePaste?.('A page cannot link to itself.');
                return true;
              }

              return false;
            }
          }
        })
      ];
    }
  });
}

/**
 * Configure the headless `PageBlockNode` / `PageLinkNode` for interactive editor use:
 * attaches the `PageBlockView` React NodeView, `Enter`-to-open shortcut, and page callbacks.
 */
export function configurePageBlockNode(
  extension: typeof PageBlockNode,
  options: NotebookEditorExtensionsOptions
): AnyExtension {
  return extension
    .extend<ExtendedPageBlockOptions>({
      addOptions() {
        return {
          onOpenChildPage: undefined,
          onOpenPageLink: undefined,
          resolveChildPageMeta: undefined,
          onCreateChildPage: undefined,
          canCreateChildPage: true,
          createChildPageDisabledReason: undefined,
          onAfterCreateChildPage: undefined,
          onCreateChildPageError: undefined,
          onOrphanedChildPage: undefined,
          onOpenPageLinkPicker: undefined,
          getCurrentDocId: undefined,
          onBlockedPagePaste: undefined
        };
      },
      addNodeView() {
        return ReactNodeViewRenderer(PageBlockView);
      }
    })
    .configure({
      onOpenChildPage: options.onOpenChildPage,
      onOpenPageLink: options.onOpenPageLink,
      resolveChildPageMeta: options.resolveChildPageMeta,
      onCreateChildPage: options.onCreateChildPage,
      canCreateChildPage: options.canCreateChildPage ?? true,
      createChildPageDisabledReason: options.createChildPageDisabledReason,
      onAfterCreateChildPage: options.onAfterCreateChildPage,
      onCreateChildPageError: options.onCreateChildPageError,
      onOrphanedChildPage: options.onOrphanedChildPage,
      onOpenPageLinkPicker: options.onOpenPageLinkPicker,
      getCurrentDocId: options.getCurrentDocId,
      onBlockedPagePaste: options.onBlockedPagePaste
    });
}

/** Nested-page editor extensions (cycle-safe paste/drop & table placement guards). */
export function createNotebookPageExtensions(
  options: NotebookEditorExtensionsOptions
): AnyExtension[] {
  return [createPagePlacementGuardExtension(options)];
}
