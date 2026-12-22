import { useEffect, useRef } from 'react';
import type { Editor } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import type { Transaction } from '@tiptap/pm/state';
import { setTextCaretAfterInsertedBlock } from '@ext/notebook/renderer/blockActions';
import { PageLinkPicker } from '@ext/notebook/renderer/PageLinkPicker';
import type { PageLinkCandidate } from '@ext/notebook/renderer/pageLinkCatalog';
import {
  getActiveHostTabId,
  getHostDocumentTab,
  useActiveHostTabId
} from '@host/renderer/cloudDocuments';
import { notebookTabDocId, notebookTabFilePath } from '@ext/notebook/renderer/notebookTabRef';

export interface PageLinkPickerRequest {
  anchorRect: DOMRect;
  range?: { from: number; to: number };
  doc?: ProseMirrorNode;
}

export interface NotebookPageLinkPickerHostProps {
  tabId: string;
  isFileTab: boolean;
  currentDocId?: string;
  editor: Editor | null;
  pickerRequest: PageLinkPickerRequest | null;
  onClose: () => void;
}

/**
 * Insert a `pageLink` block at `range` (replacing an empty paragraph like `/page`),
 * leave the caret in a paragraph after the block, and keep the entire action in one undo step.
 */
export function insertPageLinkAtRange(
  editor: Editor,
  candidate: Pick<PageLinkCandidate, 'id' | 'title'>,
  range?: { from: number; to: number }
): boolean {
  if (editor.isDestroyed || !editor.isEditable || editor.view.composing) return false;
  if (editor.isActive('table')) return false;

  const { state } = editor;
  const pageLinkType = state.schema.nodes.pageLink;
  if (!pageLinkType) return false;

  const maxPos = state.doc.content.size;
  const targetRange = range ?? { from: state.selection.from, to: state.selection.to };
  const safeFrom = Math.max(0, Math.min(targetRange.from, maxPos));
  const safeTo = Math.max(safeFrom, Math.min(targetRange.to, maxPos));

  const $from = state.doc.resolve(safeFrom);
  for (let d = $from.depth; d >= 1; d -= 1) {
    const name = $from.node(d).type.name;
    if (name === 'table' || name === 'tableCell' || name === 'tableHeader') {
      return false;
    }
  }

  const node = pageLinkType.create({ pageId: candidate.id, title: candidate.title });
  const inEmptyParagraph =
    $from.depth === 1 &&
    $from.parent.type.name === 'paragraph' &&
    $from.parent.content.size === 0 &&
    safeFrom === safeTo;

  let tr = closeHistory(state.tr).setMeta('isolateHistory', true).setMeta('skipTrailingNode', true);
  let blockEndPos: number;

  if (inEmptyParagraph) {
    const blockStart = $from.before(1);
    tr = tr.replaceWith(blockStart, $from.after(1), node);
    blockEndPos = blockStart + node.nodeSize;
  } else {
    if (safeTo > safeFrom) {
      tr = tr.delete(safeFrom, safeTo);
    }
    const mappedFrom = tr.mapping.map(safeFrom);
    const $ins = tr.doc.resolve(mappedFrom);
    const insertPos = $ins.depth >= 1 ? $ins.after(1) : mappedFrom;
    tr = tr.insert(insertPos, node);
    blockEndPos = insertPos + node.nodeSize;
  }

  tr = setTextCaretAfterInsertedBlock(tr, blockEndPos);

  editor.view.dispatch(tr.scrollIntoView());
  editor.view.dispatch(closeHistory(editor.state.tr).setMeta('skipTrailingNode', true));
  editor.view.focus();
  return true;
}

export function NotebookPageLinkPickerHost({
  tabId,
  isFileTab,
  currentDocId,
  editor,
  pickerRequest,
  onClose
}: NotebookPageLinkPickerHostProps) {
  const activeTabId = useActiveHostTabId();
  const openedDocRef = useRef<{ request: PageLinkPickerRequest; doc: ProseMirrorNode } | null>(
    null
  );
  const insertingRef = useRef(false);

  useEffect(() => {
    if (!pickerRequest) return;
    if (activeTabId !== tabId || isFileTab || !editor || editor.isDestroyed || !editor.isEditable) {
      onClose();
    }
  }, [pickerRequest, activeTabId, tabId, isFileTab, editor, onClose]);

  useEffect(() => {
    if (!pickerRequest || !editor || editor.isDestroyed) {
      openedDocRef.current = null;
      return;
    }
    const expectedDoc = pickerRequest.doc ?? editor.state.doc;
    openedDocRef.current = { request: pickerRequest, doc: expectedDoc };
    if (editor.state.doc !== expectedDoc) {
      onClose();
      return;
    }

    const handleDestroy = () => onClose();
    const handleTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (!insertingRef.current && transaction.docChanged) {
        onClose();
      }
    };
    editor.on('destroy', handleDestroy);
    editor.on('transaction', handleTransaction);
    return () => {
      editor.off('destroy', handleDestroy);
      editor.off('transaction', handleTransaction);
    };
  }, [pickerRequest, editor, onClose]);

  if (!editor || !pickerRequest || isFileTab || activeTabId !== tabId) return null;

  const handleSelect = (candidate: PageLinkCandidate) => {
    const latestTab = getHostDocumentTab(tabId);
    const latestDocId = notebookTabDocId(latestTab);
    const expectedDoc =
      pickerRequest.doc ??
      (openedDocRef.current?.request === pickerRequest ? openedDocRef.current.doc : undefined);
    const docMatches = !expectedDoc || editor.state.doc === expectedDoc;
    if (
      docMatches &&
      getActiveHostTabId() === tabId &&
      !notebookTabFilePath(latestTab) &&
      latestDocId !== candidate.id
    ) {
      insertingRef.current = true;
      try {
        insertPageLinkAtRange(editor, candidate, pickerRequest.range);
      } finally {
        insertingRef.current = false;
      }
    }
    onClose();
  };

  const handleClose = (restoreFocus = false) => {
    onClose();
    if (
      restoreFocus &&
      getActiveHostTabId() === tabId &&
      !editor.isDestroyed &&
      editor.isEditable
    ) {
      editor.view.focus();
    }
  };

  return (
    <PageLinkPicker
      anchorRect={pickerRequest.anchorRect}
      currentDocId={currentDocId}
      onSelect={handleSelect}
      onClose={handleClose}
    />
  );
}
