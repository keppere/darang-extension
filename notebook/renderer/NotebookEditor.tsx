import { useEffect, useId, useMemo, useState, type MouseEvent } from 'react';
import type { Editor } from '@tiptap/core';
import { Selection, type Transaction } from '@tiptap/pm/state';
import { EditorContent, useEditor } from '@tiptap/react';
import type { NotebookDocument, ProseMirrorDoc } from '@ext/notebook/shared/notebookTypes';
import {
  getHostDocumentTab,
  loadCloudDocuments,
  renameHostTab,
  useHostTab
} from '@host/renderer/cloudDocuments';
import { openExternalUrl } from '@host/renderer/files';
import { Button } from '@host/renderer/ui';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';
import { notebookTabDocId, notebookTabFilePath } from '@ext/notebook/renderer/notebookTabRef';
import {
  flushNotebookAutosave,
  isNotebookAutosaveSuppressed,
  scheduleNotebookAutosave,
  suppressNotebookAutosave
} from '@ext/notebook/renderer/notebookAutosave';
import {
  canonicalNotebookHash,
  stripDefaultNotebookAttrs
} from '@ext/notebook/shared/notebookDocument';
import { toEditorDoc, toStoredDoc } from '@ext/notebook/renderer/extensionBlocks';
import { BlockDragHandle } from '@ext/notebook/renderer/BlockDragHandle';
import { NotebookNavBar } from '@ext/notebook/renderer/NotebookNavBar';
import {
  appendTrailingParagraphAndFocus,
  createNotebookEditorExtensions
} from '@ext/notebook/renderer/notebookEditorExtensions';
import { NotebookTitleInput } from '@ext/notebook/renderer/NotebookTitleInput';
import {
  NotebookEmojiPickerHost,
  type EmojiPickerRequest
} from '@ext/notebook/renderer/NotebookEmojiPickerHost';
import {
  NotebookPageLinkPickerHost,
  type PageLinkPickerRequest
} from '@ext/notebook/renderer/NotebookPageLinkPickerHost';
import { SelectionToolbar } from '@ext/notebook/renderer/SelectionToolbar';
import { TableControls } from '@ext/notebook/renderer/TableControls';
import { buildNotebookPageEditorOptions } from '@ext/notebook/renderer/notebookPageActions';
import { recordKnownPageTitle } from '@ext/notebook/renderer/notebookPageTitleCache';
import {
  mirrorDocToSiblingTabs,
  mirrorTitleToSiblingTabs
} from '@ext/notebook/renderer/notebookSiblingSync';
import './notebookEditor.css';
import './notebookColors.css';
import './notebookEmoji.css';
import './notebookPages.css';

export interface NotebookEditorProps {
  tabId: string;
}

function restoreStashedStateIfMatching(tabId: string, editor: Editor): void {
  const stashed = useNotebookStore.getState().takeEditorState(tabId);
  if (!stashed) return;
  const storeDoc = useNotebookStore.getState().notebooks[tabId];
  if (!storeDoc) return;

  const stashedHash = canonicalNotebookHash({
    version: 2,
    title: '',
    doc: toStoredDoc(stashed.doc.toJSON() as ProseMirrorDoc)
  });
  const storeHash = canonicalNotebookHash({
    version: 2,
    title: '',
    doc: storeDoc.doc
  });
  if (stashedHash !== storeHash) return;

  const reconfigured = stashed.reconfigure({ plugins: editor.state.plugins });
  editor.view.updateState(reconfigured);
}

function openExternalNotebookLink(href: string): void {
  void openExternalUrl(href).catch(() => {
    // Blocked or unopenable external URLs do not need an error modal.
  });
}

function flushQuietly(tabId: string): void {
  void flushNotebookAutosave(tabId).catch(() => {
    // Failure is recorded in saveErrors[tabId] by writeNotebookSnapshot.
  });
}

function isAutomaticEditorTransaction(transaction: Transaction): boolean {
  let root = transaction.getMeta('appendedTransaction') as Transaction | undefined;
  if (!root) return false;
  while (root) {
    const parent = root.getMeta('appendedTransaction') as Transaction | undefined;
    if (!parent) break;
    root = parent;
  }
  return !root.docChanged && !root.getMeta('history$');
}

interface NotebookEditorCanvasProps {
  tabId: string;
  navEpoch: number;
  doc: NotebookDocument;
  saveError?: string;
  isFileTab: boolean;
}

function useNotebookPageEffects(
  tabId: string,
  titleInputId: string,
  blockedPageNotice: string | null,
  setBlockedPageNotice: (value: string | null) => void
): void {
  useEffect(() => {
    if (!blockedPageNotice) return;
    const timer = setTimeout(() => setBlockedPageNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [blockedPageNotice, setBlockedPageNotice]);

  useEffect(() => {
    if (!useNotebookStore.getState().consumeTitleFocus(tabId)) return;
    const input = document.getElementById(titleInputId) as HTMLTextAreaElement | null;
    if (!input) return;
    input.focus();
    input.select();
  }, [tabId, titleInputId]);
}

function focusTitleAtEnd(titleInputId: string): void {
  const input = document.getElementById(titleInputId) as HTMLTextAreaElement | null;
  if (!input) return;
  input.focus();
  const len = input.value.length;
  input.setSelectionRange(len, len);
}

function applyNotebookTitleChange(tabId: string, nextTitle: string): void {
  if (useNotebookStore.getState().loadErrors[tabId]) return;
  useNotebookStore.getState().setNotebookTitle(tabId, nextTitle);
  renameHostTab(tabId, nextTitle.trim() || 'Untitled Notebook');
  const cloudDocId = notebookTabDocId(getHostDocumentTab(tabId));
  if (cloudDocId && nextTitle.trim()) {
    recordKnownPageTitle(cloudDocId, nextTitle.trim());
  }
  mirrorTitleToSiblingTabs(tabId, nextTitle);
  scheduleNotebookAutosave(tabId);
}

function useNotebookEditorLifecycleEffects(
  editor: Editor | null,
  tabId: string,
  navEpoch: number,
  docContent: ProseMirrorDoc
): void {
  // Sync external store replacements (remote sync, AI append, discard) without undo/autosave loop.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (useNotebookStore.getState().loadErrors[tabId]) return;

    const storeHash = canonicalNotebookHash({ version: 2, title: '', doc: docContent });
    const editorHash = canonicalNotebookHash({
      version: 2,
      title: '',
      doc: toStoredDoc(stripDefaultNotebookAttrs(editor.getJSON() as ProseMirrorDoc))
    });
    if (storeHash === editorHash) return;

    suppressNotebookAutosave(tabId, () => {
      const nextNode = editor.schema.nodeFromJSON(toEditorDoc(docContent));
      const { state } = editor;
      const tr = state.tr
        .replaceWith(0, state.doc.content.size, nextNode.content)
        .setMeta('addToHistory', false)
        .setMeta('externalDocSync', true);
      editor.view.dispatch(tr);
    });
  }, [editor, docContent, tabId]);

  // Flush on hidden visibility (window minimized, system sleep, tab hidden).
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden' && !useNotebookStore.getState().loadErrors[tabId]) {
        flushQuietly(tabId);
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [tabId]);

  // Stash live EditorState + flush on unmount (hot-tab eviction), skipping when unmounted by in-tab navigation.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;

    return () => {
      const state = useNotebookStore.getState();
      if ((state.navEpochs[tabId] ?? 0) !== navEpoch) return;
      if (!state.notebooks[tabId] || state.loadErrors[tabId]) return;
      if (!editor.isDestroyed) {
        state.stashEditorState(tabId, editor.state);
      }
      flushQuietly(tabId);
    };
  }, [editor, tabId, navEpoch]);
}

function NotebookEditorCanvas({
  tabId,
  navEpoch,
  doc,
  saveError,
  isFileTab
}: NotebookEditorCanvasProps) {
  const titleInputId = useId();
  const gutterId = useId();
  const [initialContent] = useState<ProseMirrorDoc>(() => toEditorDoc(doc.doc));
  const [scrollerEl, setScrollerEl] = useState<HTMLDivElement | null>(null);
  const [emojiPickerRequest, setEmojiPickerRequest] = useState<EmojiPickerRequest | null>(null);
  const [pageLinkPickerRequest, setPageLinkPickerRequest] = useState<PageLinkPickerRequest | null>(
    null
  );
  const [blockedPageNotice, setBlockedPageNotice] = useState<string | null>(null);
  const currentCloudDocId = notebookTabDocId(useHostTab(tabId));
  useNotebookPageEffects(tabId, titleInputId, blockedPageNotice, setBlockedPageNotice);

  const extensions = useMemo(
    () =>
      createNotebookEditorExtensions({
        onMoveFocusToTitle: () => focusTitleAtEnd(titleInputId),
        onEscapeEditor: () => {
          document.getElementById(gutterId)?.focus();
        },
        onOpenExternalLink: openExternalNotebookLink,
        ...buildNotebookPageEditorOptions(tabId, isFileTab, setBlockedPageNotice),
        onOpenPageLinkPicker: (anchorRect, range, docSnapshot) => {
          setPageLinkPickerRequest({ anchorRect, range, doc: docSnapshot });
        },
        onOpenEmojiPicker: (anchorRect, range) => {
          setEmojiPickerRequest({ anchorRect, range });
        }
      }),
    [titleInputId, gutterId, tabId, isFileTab]
  );

  const editor = useEditor(
    {
      immediatelyRender: false,
      extensions,
      content: initialContent,
      editorProps: {
        attributes: {
          'data-testid': 'notebook-editor-body',
          'aria-label': 'Notebook content'
        }
      },
      onMount: ({ editor: mounted }) => {
        restoreStashedStateIfMatching(tabId, mounted);
      },
      onUpdate: ({ editor: updated, transaction }) => {
        if (transaction.getMeta('externalDocSync')) return;
        if (isAutomaticEditorTransaction(transaction)) return;
        if (useNotebookStore.getState().loadErrors[tabId]) return;
        if (isNotebookAutosaveSuppressed(tabId)) return;

        const nextDoc = toStoredDoc(stripDefaultNotebookAttrs(updated.getJSON() as ProseMirrorDoc));
        useNotebookStore.getState().setNotebookDoc(tabId, nextDoc);
        mirrorDocToSiblingTabs(tabId, nextDoc);
        scheduleNotebookAutosave(tabId);
      },
      onBlur: () => {
        if (useNotebookStore.getState().loadErrors[tabId]) return;
        flushQuietly(tabId);
      }
    },
    [extensions]
  );

  useNotebookEditorLifecycleEffects(editor, tabId, navEpoch, doc.doc);

  const handleTitleChange = (nextTitle: string) => applyNotebookTitleChange(tabId, nextTitle);

  const handleTitleBlur = () => {
    if (useNotebookStore.getState().loadErrors[tabId]) return;
    flushQuietly(tabId);
  };

  const handleEnterToBody = () => {
    if (!editor || editor.isDestroyed) return;
    // TipTap's focus() defers view.focus() via requestAnimationFrame, racing fast keystrokes and Backspace.
    const { state, view } = editor;
    const start = Selection.atStart(state.doc);
    if (!state.selection.eq(start)) {
      view.dispatch(state.tr.setSelection(start).scrollIntoView());
    }
    view.focus();
  };

  const handleRetrySave = () => {
    useNotebookStore.getState().clearSaveError(tabId);
    flushQuietly(tabId);
  };

  const handleScrollerMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !editor || editor.isDestroyed || !editor.isEditable) return;
    // Ignore React synthetic events bubbling from portaled menus/toolbars or editor gutter/table controls.
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    if (
      event.target instanceof Element &&
      event.target.closest(
        '.notebook-nav-bar, .notebook-drag-handle-portal, [data-notebook-table-control="true"]'
      )
    ) {
      return;
    }
    const host = scrollerEl?.querySelector('.notebook-editor-host');
    if (!host) return;
    const hostRect = host.getBoundingClientRect();
    if ((hostRect.height <= 0 && hostRect.bottom <= 0) || event.clientY <= hostRect.bottom) return;
    if (appendTrailingParagraphAndFocus(editor)) {
      event.preventDefault();
    }
  };

  return (
    <div className="notebook-page-root" data-testid="notebook-page-root">
      <NotebookNavBar tabId={tabId} />
      <div
        ref={setScrollerEl}
        className="notebook-page-scroller"
        data-testid="notebook-editor"
        onMouseDown={handleScrollerMouseDown}
      >
        <div className="notebook-page-container">
          <NotebookTitleInput
            id={titleInputId}
            title={doc.title}
            onTitleChange={handleTitleChange}
            onEnterToBody={handleEnterToBody}
            onBlur={handleTitleBlur}
          />
          {blockedPageNotice && (
            <div
              role="status"
              data-testid="notebook-page-notice"
              className="border-border bg-bg-surface text-text-secondary mb-3 flex items-center justify-between gap-2 rounded-md border px-3 py-1.5 text-xs"
            >
              <span>{blockedPageNotice}</span>
              <Button variant="ghost" size="sm" onClick={() => setBlockedPageNotice(null)}>
                Dismiss
              </Button>
            </div>
          )}
          {saveError && (
            <div
              role="status"
              data-testid="notebook-save-error"
              className="border-border bg-bg-surface mb-3 flex items-center justify-between gap-2 rounded-md border px-3 py-1.5 text-xs"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="text-error shrink-0 font-medium">Not saved</span>
                <span className="text-text-secondary truncate" title={saveError}>
                  {saveError}
                </span>
              </div>
              <Button
                variant="secondary"
                size="sm"
                data-testid="notebook-save-retry"
                onClick={handleRetrySave}
              >
                Retry
              </Button>
            </div>
          )}
          <div className="notebook-editor-host" data-testid="notebook-content">
            <BlockDragHandle editor={editor} gutterId={gutterId} scrollerEl={scrollerEl} />
            <TableControls editor={editor} scrollerEl={scrollerEl} />
            <SelectionToolbar editor={editor} scrollerEl={scrollerEl} />
            <NotebookEmojiPickerHost
              editor={editor}
              pickerRequest={emojiPickerRequest}
              onClose={() => setEmojiPickerRequest(null)}
            />
            <NotebookPageLinkPickerHost
              tabId={tabId}
              isFileTab={isFileTab}
              currentDocId={currentCloudDocId}
              editor={editor}
              pickerRequest={pageLinkPickerRequest}
              onClose={() => setPageLinkPickerRequest(null)}
            />
            <EditorContent editor={editor} className="notebook-tiptap" />
          </div>
        </div>
      </div>
    </div>
  );
}

export function NotebookEditor({ tabId }: NotebookEditorProps) {
  const doc = useNotebookStore(s => s.notebooks[tabId]);
  const loadError = useNotebookStore(s => s.loadErrors[tabId]);
  const saveError = useNotebookStore(s => s.saveErrors[tabId]);
  const navEpoch = useNotebookStore(s => s.navEpochs[tabId] ?? 0);
  const tab = useHostTab(tabId);
  const tabDocId = notebookTabDocId(tab);
  const tabFilePath = notebookTabFilePath(tab);

  if (loadError) {
    return (
      <div
        data-testid="notebook-load-error"
        className="bg-bg-base flex h-full w-full flex-col font-sans"
      >
        <NotebookNavBar tabId={tabId} />
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
          <div className="border-border bg-bg-surface flex max-w-md flex-col items-center gap-3 rounded-md border p-6 shadow-sm">
            <div className="text-text-primary text-sm font-semibold">
              Couldn&apos;t open this notebook
            </div>
            <div className="text-text-secondary text-xs">{loadError}</div>
            {tabFilePath && (
              <div className="text-text-muted bg-bg-base border-border max-w-full rounded border px-2 py-1 font-mono text-xs break-all">
                {tabFilePath}
              </div>
            )}
            <div className="mt-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  if (tabDocId) void loadCloudDocuments();
                  useNotebookStore.getState().clearLoadError(tabId);
                }}
              >
                Retry
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!doc) {
    return (
      <div
        role="status"
        className="bg-bg-base text-text-muted flex h-full flex-col items-center justify-center p-6 font-sans"
      >
        Loading notebook…
      </div>
    );
  }

  return (
    <NotebookEditorCanvas
      key={`${tabId}:${navEpoch}`}
      tabId={tabId}
      navEpoch={navEpoch}
      doc={doc}
      saveError={saveError}
      isFileTab={Boolean(tabFilePath)}
    />
  );
}
