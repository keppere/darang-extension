import { createElement } from 'react';
import type { Editor, Range } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import type { Transaction } from '@tiptap/pm/state';
import { FileText, Link2 } from 'lucide-react';
import { setTextCaretAfterInsertedBlock } from '@ext/notebook/renderer/blockActions';
import {
  matchSlashCommands,
  resolveCaretAnchorRect,
  type SlashCommandItem
} from '@ext/notebook/renderer/SlashMenu';
import type { CreateChildPageResult } from '@ext/notebook/renderer/pageBlockNode';
import { errorMessage } from '@shared/utils/errors';

interface PageExtensionRuntimeOptions {
  onCreateChildPage?: () => Promise<CreateChildPageResult | null>;
  onAfterCreateChildPage?: (pageId: string) => void;
  onCreateChildPageError?: (message: string) => void;
  onOrphanedChildPage?: (created: CreateChildPageResult) => void;
  onBlockedPagePaste?: (message: string) => void;
  onOpenPageLinkPicker?: (
    anchorRect: DOMRect,
    range?: { from: number; to: number },
    doc?: ProseMirrorNode
  ) => void;
  canCreateChildPage?: boolean;
  createChildPageDisabledReason?: string;
}

const DEFAULT_DISABLED_REASON = 'Unavailable in .dnb file tabs';

function getPageRuntimeOptions(editor?: Editor | null): PageExtensionRuntimeOptions {
  const ext = editor?.extensionManager.extensions.find(e => e.name === 'pageBlock');
  return (ext?.options as PageExtensionRuntimeOptions | undefined) ?? {};
}

function insertChildPageAtRange(editor: Editor, range: Range): void {
  const opts = getPageRuntimeOptions(editor);
  if (opts.canCreateChildPage === false || !opts.onCreateChildPage) return;

  let mappedFrom = range.from;
  let mappedTo = range.to;
  const trackTx = ({ transaction }: { transaction: Transaction }) => {
    if (!transaction.docChanged) return;
    mappedFrom = transaction.mapping.map(mappedFrom, 1);
    mappedTo = transaction.mapping.map(mappedTo, -1);
  };
  editor.on('transaction', trackTx);

  void opts
    .onCreateChildPage()
    .then(created => {
      editor.off('transaction', trackTx);
      if (!created) return;
      if (editor.isDestroyed || !editor.isEditable) {
        opts.onOrphanedChildPage?.(created);
        return;
      }

      const { state } = editor;
      const pageBlockType = state.schema.nodes.pageBlock;
      if (!pageBlockType) return;

      const safeFrom = Math.max(0, Math.min(mappedFrom, state.doc.content.size));
      const safeTo = Math.max(safeFrom, Math.min(mappedTo, state.doc.content.size));
      const node = pageBlockType.create({ pageId: created.pageId, title: created.title });

      const $from = state.doc.resolve(safeFrom);
      const inEmptySlashParagraph =
        $from.depth === 1 &&
        $from.parent.type.name === 'paragraph' &&
        safeFrom === $from.start(1) &&
        safeTo === $from.end(1);

      let tr = state.tr.setMeta('skipTrailingNode', true);
      let blockEndPos: number;
      if (inEmptySlashParagraph) {
        const blockStart = $from.before(1);
        tr = tr.replaceWith(blockStart, $from.after(1), node);
        blockEndPos = blockStart + node.nodeSize;
      } else {
        tr = tr.delete(safeFrom, safeTo);
        const insertAt = tr.mapping.map(safeFrom);
        const $ins = tr.doc.resolve(insertAt);
        const blockPos = $ins.depth >= 1 ? $ins.after(1) : insertAt;
        tr = tr.insert(blockPos, node);
        blockEndPos = blockPos + node.nodeSize;
      }

      tr = setTextCaretAfterInsertedBlock(tr, blockEndPos);
      editor.view.dispatch(tr.scrollIntoView());
      opts.onAfterCreateChildPage?.(created.pageId);
    })
    .catch(err => {
      editor.off('transaction', trackTx);
      const reportError = opts.onCreateChildPageError ?? opts.onBlockedPagePaste;
      reportError?.(errorMessage(err));
    });
}

const BASE_PAGE_SLASH_COMMAND: SlashCommandItem = {
  id: 'page',
  title: 'Page',
  description: 'Embed a subpage inside this page',
  keywords: ['page', 'subpage', 'child', 'nested'],
  icon: createElement(FileText, { size: 14 }),
  command: (editor, range) => {
    insertChildPageAtRange(editor, range);
  }
};

const BASE_PAGE_LINK_SLASH_COMMAND: SlashCommandItem = {
  id: 'pageLink',
  title: 'Link to page',
  description: 'Link to an existing notebook page',
  keywords: ['link', 'page', 'link to page', 'reference', 'existing'],
  icon: createElement(Link2, { size: 14 }),
  command: (editor, range) => {
    const opts = getPageRuntimeOptions(editor);
    if (opts.canCreateChildPage === false) return;
    const anchorRect = resolveCaretAnchorRect(editor, range.from);
    editor.chain().focus().deleteRange(range).run();
    opts.onOpenPageLinkPicker?.(anchorRect, { from: range.from, to: range.from }, editor.state.doc);
  }
};

export const PAGE_SLASH_COMMANDS: readonly SlashCommandItem[] = [
  BASE_PAGE_SLASH_COMMAND,
  BASE_PAGE_LINK_SLASH_COMMAND
];

/** Return matching page slash commands; hidden inside tables and disabled in `.dnb` file tabs. */
export function filterPageSlashCommands(query: string, editor?: Editor | null): SlashCommandItem[] {
  if (editor?.isActive('table')) return [];

  const opts = getPageRuntimeOptions(editor);
  const disabledReason = opts.createChildPageDisabledReason ?? DEFAULT_DISABLED_REASON;
  const items = PAGE_SLASH_COMMANDS.map(base =>
    opts.canCreateChildPage === false
      ? { ...base, disabled: true, description: disabledReason }
      : base
  );

  return matchSlashCommands(items, query);
}
