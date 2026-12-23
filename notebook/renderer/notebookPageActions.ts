import type { Editor } from '@tiptap/core';
import type { CloudDocument } from '@shared/types/document.types';
import {
  createCloudDocumentInStore,
  deleteHostCloudDocument,
  getCloudSyncState,
  getHostCloudDocuments,
  getHostDocumentTab,
  getHostTabs,
  openHostCloudDocumentTab,
  setHostTabCloudDocumentId,
  switchHostTabCloudDocument
} from '@host/renderer/cloudDocuments';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';
import { deleteBlockAt } from '@ext/notebook/renderer/blockActions';
import {
  cancelNotebookAutosave,
  flushNotebookAutosave
} from '@ext/notebook/renderer/notebookAutosave';
import { confirmAndDeleteNotebook } from '@ext/notebook/renderer/notebookDelete';
import {
  findBackTarget,
  findForwardTarget,
  moveNavHistoryToIndex,
  pushNavHistory,
  type NotebookTabHistory
} from '@ext/notebook/renderer/notebookNavHistory';
import { validateNotebookJson } from '@ext/notebook/renderer/notebookSerialization';
import { recordKnownPageTitle } from '@ext/notebook/renderer/notebookPageTitleCache';
import type { NotebookDocument } from '@ext/notebook/shared/notebookTypes';
import { createEmptyNotebookV2, serializeNotebookV2 } from '@ext/notebook/shared/notebookDocument';
import { extractPageIdsFromDoc } from '@ext/notebook/renderer/notebookPages';
import { findSiblingNotebookTabIds } from '@ext/notebook/renderer/notebookSiblingSync';
import type { OpenPageOptions } from '@ext/notebook/renderer/pageBlockNode';
import {
  isNotebookHostTab,
  notebookTabDocId,
  notebookTabFilePath
} from '@ext/notebook/renderer/notebookTabRef';

export async function ensureParentTabSaved(parentTabId: string): Promise<string | null> {
  const tab = getHostDocumentTab(parentTabId);
  if (!tab || !isNotebookHostTab(tab) || notebookTabFilePath(tab)) return null;

  await flushNotebookAutosave(parentTabId);

  const refreshedTab = getHostDocumentTab(parentTabId);
  if (!refreshedTab) return null;
  const refreshedDocId = notebookTabDocId(refreshedTab);
  if (refreshedDocId) return refreshedDocId;

  const nbDoc = useNotebookStore.getState().notebooks[parentTabId];
  if (!nbDoc) return null;
  const title = nbDoc.title.trim() || refreshedTab.title || 'Untitled Notebook';
  const created = await createCloudDocumentInStore(title, 'notebook', serializeNotebookV2(nbDoc));
  if (!created) {
    throw new Error(getCloudSyncState().error || 'Could not save parent notebook');
  }
  setHostTabCloudDocumentId(parentTabId, created.id);
  useNotebookStore.getState().markSaved(parentTabId);
  return created.id;
}

/**
 * Create a new child notebook document for `parentTabId`, saving an unsaved parent first.
 * Returns `{ pageId, title }` or `null` if unavailable/cancelled.
 */
export async function createChildPageForTab(
  parentTabId: string
): Promise<{ pageId: string; title: string } | null> {
  const tab = getHostDocumentTab(parentTabId);
  if (!tab || !isNotebookHostTab(tab) || notebookTabFilePath(tab)) return null;

  const parentDocId = await ensureParentTabSaved(parentTabId);
  if (!parentDocId) return null;

  const initialTitle = 'Untitled';
  const childDoc = await createCloudDocumentInStore(
    initialTitle,
    'notebook',
    serializeNotebookV2(createEmptyNotebookV2(initialTitle))
  );
  if (!childDoc) {
    throw new Error(getCloudSyncState().error || 'Could not create child page');
  }

  return { pageId: childDoc.id, title: childDoc.name };
}

const activeNavSeq = new Map<string, number>();

export interface OpenLinkedPageOptions {
  recordViaParent?: boolean;
  newTab?: boolean;
  focusTitle?: boolean;
}

function nextNavSeq(tabId: string): number {
  const seq = (activeNavSeq.get(tabId) ?? 0) + 1;
  activeNavSeq.set(tabId, seq);
  return seq;
}

async function flushSourceTabForNavigation(sourceTabId: string): Promise<boolean> {
  if (useNotebookStore.getState().loadErrors[sourceTabId]) return true;
  try {
    await flushNotebookAutosave(sourceTabId);
    return !useNotebookStore.getState().isDirty(sourceTabId);
  } catch {
    return false;
  }
}

async function flushOpenSiblingsForDoc(excludeTabId: string, docId: string): Promise<void> {
  for (const siblingId of findSiblingNotebookTabIds(excludeTabId, docId)) {
    const store = useNotebookStore.getState();
    if (store.loadErrors[siblingId] || !store.isDirty(siblingId)) continue;
    try {
      await flushNotebookAutosave(siblingId);
    } catch {
      // If flush fails (e.g. offline), resolveLiveSiblingSnapshot still carries over unsaved edits.
    }
  }
}

function resolveLiveSiblingSnapshot(
  excludeTabId: string,
  docId: string
): { doc: NotebookDocument; savedHash: string } | undefined {
  const store = useNotebookStore.getState();
  for (const siblingId of findSiblingNotebookTabIds(excludeTabId, docId)) {
    if (store.loadErrors[siblingId]) continue;
    const siblingDoc = store.notebooks[siblingId];
    if (!siblingDoc || !store.isDirty(siblingId)) continue;
    return {
      doc: siblingDoc,
      savedHash: store.savedHashes[siblingId] ?? ''
    };
  }
  return undefined;
}

function applyResolvedTargetSwitch(
  tabId: string,
  cloudDoc: CloudDocument,
  nextHistory: NotebookTabHistory,
  nextViaParentDocId: string | undefined,
  focusTitle?: boolean
): void {
  const liveSibling = resolveLiveSiblingSnapshot(tabId, cloudDoc.id);
  if (liveSibling) {
    cancelNotebookAutosave(tabId);
    const resolvedTitle = liveSibling.doc.title.trim() || cloudDoc.name || 'Untitled';
    recordKnownPageTitle(cloudDoc.id, resolvedTitle);
    useNotebookStore.getState().navigateToDocument(tabId, liveSibling.doc, {
      history: nextHistory,
      focusTitle,
      savedHash: liveSibling.savedHash
    });
    switchHostTabCloudDocument(tabId, cloudDoc.id, resolvedTitle, {
      connectionId: cloudDoc.connectionId,
      database: cloudDoc.database,
      viaParentDocId: nextViaParentDocId
    });
    return;
  }
  applyInTabSwitch(tabId, cloudDoc, nextHistory, nextViaParentDocId, focusTitle);
}

function focusOrCreateDocTab(
  pageId: string,
  viaParentDocId: string | undefined,
  focusTitle?: boolean
): boolean {
  const existingTab = getHostTabs().find(t => notebookTabDocId(t) === pageId);
  const cloudDoc = getHostCloudDocuments().find(d => d.id === pageId);
  if (!existingTab && !cloudDoc) return false;

  const targetTabId = openHostCloudDocumentTab(
    pageId,
    cloudDoc?.name ?? existingTab?.title ?? 'Untitled',
    'notebook',
    cloudDoc?.content ?? '',
    {
      connectionId: cloudDoc?.connectionId ?? existingTab?.connectionId,
      database: cloudDoc?.database ?? existingTab?.database,
      ...(viaParentDocId ? { viaParentDocId } : {})
    }
  );
  if (focusTitle && targetTabId) {
    useNotebookStore.getState().requestTitleFocus(targetTabId);
  }
  return true;
}

function applyInTabSwitch(
  tabId: string,
  cloudDoc: CloudDocument,
  nextHistory: NotebookTabHistory,
  nextViaParentDocId: string | undefined,
  focusTitle?: boolean
): void {
  cancelNotebookAutosave(tabId);
  if (cloudDoc.content === null || cloudDoc.content === undefined) {
    useNotebookStore
      .getState()
      .navigateToLoadError(tabId, 'The saved copy of this notebook has no content.', nextHistory);
    switchHostTabCloudDocument(tabId, cloudDoc.id, cloudDoc.name || 'Untitled', {
      connectionId: cloudDoc.connectionId,
      database: cloudDoc.database,
      viaParentDocId: nextViaParentDocId
    });
    return;
  }

  const validation = validateNotebookJson(cloudDoc.content || '{"cells":[]}', 'cloud', {
    documentName: cloudDoc.name
  });
  if (validation.ok) {
    const resolvedTitle = validation.doc.title.trim() || cloudDoc.name || 'Untitled';
    recordKnownPageTitle(cloudDoc.id, resolvedTitle);
    useNotebookStore.getState().navigateToDocument(tabId, validation.doc, {
      history: nextHistory,
      focusTitle
    });
    switchHostTabCloudDocument(tabId, cloudDoc.id, resolvedTitle, {
      connectionId: cloudDoc.connectionId,
      database: cloudDoc.database,
      viaParentDocId: nextViaParentDocId
    });
  } else {
    useNotebookStore.getState().navigateToLoadError(tabId, validation.error, nextHistory);
    switchHostTabCloudDocument(tabId, cloudDoc.id, cloudDoc.name || 'Untitled', {
      connectionId: cloudDoc.connectionId,
      database: cloudDoc.database,
      viaParentDocId: nextViaParentDocId
    });
  }
}

async function openPageInNewTab(
  sourceTabId: string,
  pageId: string,
  options: OpenLinkedPageOptions
): Promise<boolean> {
  const sourceTab = getHostDocumentTab(sourceTabId);
  if (sourceTab && !useNotebookStore.getState().loadErrors[sourceTabId]) {
    try {
      await flushNotebookAutosave(sourceTabId);
    } catch {
      // Failure is tracked in saveErrors[sourceTabId]; in-memory edits remain safe in useNotebookStore.
    }
  }
  const latestSourceTab = getHostDocumentTab(sourceTabId);
  const viaParentDocId =
    options.recordViaParent === false ? undefined : notebookTabDocId(latestSourceTab);
  return focusOrCreateDocTab(pageId, viaParentDocId, options.focusTitle);
}

/**
 * Flush the parent's newly inserted `pageBlock` and open the child page in the same tab
 * with its title focused (falling back to a new tab if the parent flush fails).
 */
export async function flushParentAndOpenChildPage(
  parentTabId: string,
  pageId: string
): Promise<boolean> {
  return openLinkedPageFromTab(parentTabId, pageId, {
    recordViaParent: true,
    focusTitle: true
  });
}

/**
 * Flush pending edits on `sourceTabId` and open `pageId` in the same tab (default)
 * or in a separate tab when `options.newTab` is true.
 * Pass `recordViaParent: false` when navigating via breadcrumbs or `pageLink` so `viaParentDocId` isn't overwritten.
 */
export async function openLinkedPageFromTab(
  sourceTabId: string,
  pageId: string,
  options: OpenLinkedPageOptions = {}
): Promise<boolean> {
  if (options.newTab) {
    return openPageInNewTab(sourceTabId, pageId, options);
  }

  const sourceTab = getHostDocumentTab(sourceTabId);
  if (!sourceTab || !isNotebookHostTab(sourceTab)) return false;
  if (notebookTabFilePath(sourceTab)) {
    return openPageInNewTab(sourceTabId, pageId, options);
  }

  const seq = nextNavSeq(sourceTabId);
  const flushedCleanly = await flushSourceTabForNavigation(sourceTabId);
  if (activeNavSeq.get(sourceTabId) !== seq) return false;

  const refreshedTab = getHostDocumentTab(sourceTabId);
  if (!refreshedTab || !isNotebookHostTab(refreshedTab)) return false;

  const sourceDocId = notebookTabDocId(refreshedTab);
  const viaParentDocId = options.recordViaParent === false ? undefined : sourceDocId;

  if (!flushedCleanly) {
    if (options.focusTitle) {
      return focusOrCreateDocTab(pageId, viaParentDocId, true);
    }
    return false;
  }

  if (sourceDocId === pageId) return true;

  await flushOpenSiblingsForDoc(sourceTabId, pageId);
  if (activeNavSeq.get(sourceTabId) !== seq) return false;

  const latestSourceTab = getHostDocumentTab(sourceTabId);
  if (!latestSourceTab || !isNotebookHostTab(latestSourceTab)) return false;

  const cloudDoc = getHostCloudDocuments().find(d => d.id === pageId);
  if (!cloudDoc) return false;

  if (!sourceDocId) {
    return focusOrCreateDocTab(pageId, viaParentDocId, options.focusTitle);
  }

  const currentHistory = useNotebookStore.getState().navHistory[sourceTabId];
  const nextHistory = pushNavHistory(
    currentHistory,
    { docId: sourceDocId, viaParentDocId: latestSourceTab.viaParentDocId },
    { docId: cloudDoc.id, viaParentDocId }
  );
  applyResolvedTargetSwitch(sourceTabId, cloudDoc, nextHistory, viaParentDocId, options.focusTitle);
  return true;
}

/** Navigate backward or forward through a notebook tab's in-tab page history. */
export async function navigateNotebookHistory(
  tabId: string,
  direction: 'back' | 'forward'
): Promise<boolean> {
  const sourceTab = getHostDocumentTab(tabId);
  const initialHistory = useNotebookStore.getState().navHistory[tabId];
  if (!sourceTab || !isNotebookHostTab(sourceTab) || !initialHistory) return false;

  const syncState = getCloudSyncState();
  const isAvailable = (docId: string) =>
    !syncState.hasLoaded || syncState.documents.some(d => d.id === docId);
  const initialTarget =
    direction === 'back'
      ? findBackTarget(initialHistory, isAvailable)
      : findForwardTarget(initialHistory, isAvailable);
  if (!initialTarget) return false;

  const seq = nextNavSeq(tabId);
  const flushedCleanly = await flushSourceTabForNavigation(tabId);
  if (activeNavSeq.get(tabId) !== seq) return false;
  if (!flushedCleanly) return false;

  const latestTab = getHostDocumentTab(tabId);
  const latestHistory = useNotebookStore.getState().navHistory[tabId];
  if (!latestTab || !isNotebookHostTab(latestTab) || !latestHistory) return false;

  const latestSync = getCloudSyncState();
  const isLatestAvailable = (docId: string) =>
    !latestSync.hasLoaded || latestSync.documents.some(d => d.id === docId);
  const target =
    direction === 'back'
      ? findBackTarget(latestHistory, isLatestAvailable)
      : findForwardTarget(latestHistory, isLatestAvailable);
  if (!target) return false;

  await flushOpenSiblingsForDoc(tabId, target.entry.docId);
  if (activeNavSeq.get(tabId) !== seq) return false;

  const currentTabAfterFlush = getHostDocumentTab(tabId);
  const currentHistoryAfterFlush = useNotebookStore.getState().navHistory[tabId];
  if (
    !currentTabAfterFlush ||
    !isNotebookHostTab(currentTabAfterFlush) ||
    !currentHistoryAfterFlush
  ) {
    return false;
  }

  const syncAfterFlush = getCloudSyncState();
  const isAvailableAfterFlush = (docId: string) =>
    !syncAfterFlush.hasLoaded || syncAfterFlush.documents.some(d => d.id === docId);
  const finalTarget =
    direction === 'back'
      ? findBackTarget(currentHistoryAfterFlush, isAvailableAfterFlush)
      : findForwardTarget(currentHistoryAfterFlush, isAvailableAfterFlush);
  if (!finalTarget) return false;

  const cloudDoc = getHostCloudDocuments().find(d => d.id === finalTarget.entry.docId);
  if (!cloudDoc) return false;

  const nextHistory = moveNavHistoryToIndex(currentHistoryAfterFlush, finalTarget.index);
  applyResolvedTargetSwitch(tabId, cloudDoc, nextHistory, finalTarget.entry.viaParentDocId, false);
  return true;
}

/**
 * Handle a child page created after the parent editor unmounted or became uneditable mid-flight:
 * link it on the parent store doc if the tab is still open, or delete the orphan if the tab closed.
 */
export async function handleOrphanedChildPage(
  parentTabId: string,
  created: { pageId: string; title: string }
): Promise<void> {
  const parentTab = getHostDocumentTab(parentTabId);
  const nbDoc = useNotebookStore.getState().notebooks[parentTabId];
  const loadError = useNotebookStore.getState().loadErrors[parentTabId];

  if (parentTab && nbDoc && !loadError) {
    if (!extractPageIdsFromDoc(nbDoc.doc).includes(created.pageId)) {
      const existingContent = nbDoc.doc.content ?? [];
      const pageBlockNode = {
        type: 'pageBlock',
        attrs: { pageId: created.pageId, title: created.title }
      };
      useNotebookStore.getState().setNotebookDoc(parentTabId, {
        ...nbDoc.doc,
        content: [...existingContent, pageBlockNode]
      });
    }
    try {
      await flushNotebookAutosave(parentTabId);
    } catch {
      // Failure is recorded in saveErrors[parentTabId] by writeNotebookSnapshot.
    }
    return;
  }

  try {
    await deleteHostCloudDocument(created.pageId);
  } catch {
    // Best-effort cleanup when the parent tab is already gone.
  }
}

export function buildNotebookPageEditorOptions(
  tabId: string,
  isFileTab: boolean,
  onBlockedPagePaste: (message: string) => void
) {
  return {
    canCreateChildPage: !isFileTab,
    onCreateChildPage: () => createChildPageForTab(tabId),
    onAfterCreateChildPage: (pageId: string) => {
      void flushParentAndOpenChildPage(tabId, pageId);
    },
    onCreateChildPageError: onBlockedPagePaste,
    onOrphanedChildPage: (created: { pageId: string; title: string }) => {
      void handleOrphanedChildPage(tabId, created);
    },
    onOpenChildPage: (pageId: string, opts?: OpenPageOptions) => {
      void openLinkedPageFromTab(tabId, pageId, { newTab: opts?.newTab });
    },
    onOpenPageLink: (pageId: string, opts?: OpenPageOptions) => {
      void openLinkedPageFromTab(tabId, pageId, {
        recordViaParent: false,
        newTab: opts?.newTab
      });
    },
    getCurrentDocId: () => notebookTabDocId(getHostDocumentTab(tabId)),
    onBlockedPagePaste
  };
}

function findPageBlockPos(editor: Editor, pageId: string, hintPos?: number): number | null {
  const { doc } = editor.state;
  if (hintPos !== undefined && hintPos >= 0 && hintPos <= doc.content.size) {
    const nodeAtHint = doc.nodeAt(hintPos);
    if (nodeAtHint?.type.name === 'pageBlock' && nodeAtHint.attrs.pageId === pageId) {
      return hintPos;
    }
  }
  let found: number | null = null;
  doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (node.type.name === 'pageBlock' && node.attrs.pageId === pageId) {
      found = pos;
      return false;
    }
    return true;
  });
  return found;
}

/**
 * Permanently delete a child page from a `pageBlock`'s block menu (with confirmation & subpage option),
 * then remove the block from the parent editor.
 */
export async function deleteLinkedPagePermanently(
  editor: Editor,
  blockPos: number,
  pageId: string
): Promise<boolean> {
  const doc = getHostCloudDocuments().find(d => d.id === pageId);
  if (!doc) return false;

  const deleted = await confirmAndDeleteNotebook(pageId, doc.name);
  if (!deleted) return false;

  if (!editor.isDestroyed && editor.isEditable) {
    const targetPos = findPageBlockPos(editor, pageId, blockPos);
    if (targetPos !== null) {
      deleteBlockAt(editor, targetPos);
    }
  }
  return true;
}
