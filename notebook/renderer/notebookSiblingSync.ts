import { getHostDocumentTab, getHostTabs, renameHostTab } from '@host/renderer/cloudDocuments';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';
import { isNotebookHostTab, notebookTabDocId } from '@ext/notebook/renderer/notebookTabRef';
import { canonicalNotebookHash } from '@ext/notebook/shared/notebookDocument';
import type { ProseMirrorDoc } from '@ext/notebook/shared/notebookTypes';

/** Return open notebook tab IDs (excluding `sourceTabId`) bound to `docId`. */
export function findSiblingNotebookTabIds(
  sourceTabId: string,
  docId: string | undefined
): string[] {
  if (!docId) return [];
  const siblings: string[] = [];
  for (const tab of getHostTabs()) {
    if (tab.id === sourceTabId || !isNotebookHostTab(tab)) continue;
    if (notebookTabDocId(tab) === docId) {
      siblings.push(tab.id);
    }
  }
  return siblings;
}

/**
 * Mirror an in-memory body edit from `sourceTabId` to any other open notebook tab
 * viewing the same cloud document, without scheduling duplicate autosaves.
 */
export function mirrorDocToSiblingTabs(sourceTabId: string, nextDoc: ProseMirrorDoc): void {
  const docId = notebookTabDocId(getHostDocumentTab(sourceTabId));
  const siblings = findSiblingNotebookTabIds(sourceTabId, docId);
  if (siblings.length === 0) return;

  const store = useNotebookStore.getState();
  for (const siblingId of siblings) {
    if (store.loadErrors[siblingId] || !store.notebooks[siblingId]) continue;
    store.setNotebookDoc(siblingId, nextDoc);
  }
}

/**
 * Mirror a title edit from `sourceTabId` to any other open notebook tab
 * viewing the same cloud document.
 */
export function mirrorTitleToSiblingTabs(sourceTabId: string, nextTitle: string): void {
  const docId = notebookTabDocId(getHostDocumentTab(sourceTabId));
  const siblings = findSiblingNotebookTabIds(sourceTabId, docId);
  if (siblings.length === 0) return;

  const store = useNotebookStore.getState();
  const displayTitle = nextTitle.trim() || 'Untitled Notebook';
  for (const siblingId of siblings) {
    if (store.loadErrors[siblingId] || !store.notebooks[siblingId]) continue;
    store.setNotebookTitle(siblingId, nextTitle);
    renameHostTab(siblingId, displayTitle);
  }
}

/**
 * Update `savedHashes` (and clear save errors) on sibling tabs bound to `docId`
 * after `sourceTabId` successfully persists `snapshotHash` to the cloud store.
 */
export function markSiblingTabsSaved(
  sourceTabId: string,
  docId: string,
  snapshotHash: string
): void {
  const siblings = findSiblingNotebookTabIds(sourceTabId, docId);
  if (siblings.length === 0) return;

  const store = useNotebookStore.getState();
  for (const siblingId of siblings) {
    if (store.loadErrors[siblingId]) continue;
    const latestDoc = store.notebooks[siblingId];
    if (!latestDoc) continue;
    if (canonicalNotebookHash(latestDoc) === snapshotHash) {
      store.markSaved(siblingId);
    } else {
      useNotebookStore.setState(s => ({
        savedHashes: { ...s.savedHashes, [siblingId]: snapshotHash }
      }));
      store.clearSaveError(siblingId);
    }
  }
}
