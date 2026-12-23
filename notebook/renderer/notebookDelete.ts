import {
  getHostCloudDocuments,
  getHostTabs,
  deleteHostCloudDocument
} from '@host/renderer/cloudDocuments';
import { alertHostDialog, confirmHostDialog } from '@host/renderer/uiState';
import type { ProseMirrorDoc } from '@ext/notebook/shared/notebookTypes';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';
import {
  analyzePageDelete,
  buildNotebookPageGraph,
  extractPageIdsFromDoc,
  extractPageLinkIdsFromDoc,
  findProtectedCandidateIds
} from '@ext/notebook/renderer/notebookPages';
import {
  isNotebookHostTab,
  notebookTabDocId,
  notebookTabFilePath
} from '@ext/notebook/renderer/notebookTabRef';

/** Collect live ProseMirror docs from open cloud notebook tabs so unsaved pageBlocks and pageLinks are included. */
export function collectOpenNotebookDocsByDocId(): Map<string, ProseMirrorDoc> {
  const out = new Map<string, ProseMirrorDoc>();
  const tabs = getHostTabs();
  const notebooks = useNotebookStore.getState().notebooks;
  for (const tab of tabs) {
    if (!isNotebookHostTab(tab)) continue;
    const docId = notebookTabDocId(tab);
    if (!docId) continue;
    const doc = notebooks[tab.id];
    if (doc) out.set(docId, doc.doc);
  }
  return out;
}

/** Collect page IDs referenced by open unsaved new notebooks (which do not have a cloudDocumentId yet). */
function collectUnsavedNewNotebookProtectedPageIds(): Set<string> {
  const protectedIds = new Set<string>();
  const tabs = getHostTabs();
  const notebooks = useNotebookStore.getState().notebooks;
  for (const tab of tabs) {
    if (!isNotebookHostTab(tab)) continue;
    if (notebookTabFilePath(tab) || notebookTabDocId(tab)) continue;
    const doc = notebooks[tab.id];
    if (!doc) continue;
    for (const id of extractPageLinkIdsFromDoc(doc.doc)) protectedIds.add(id);
    for (const id of extractPageIdsFromDoc(doc.doc)) protectedIds.add(id);
  }
  return protectedIds;
}

function analyzeNotebookDelete(docId: string) {
  const documents = getHostCloudDocuments();
  const graph = buildNotebookPageGraph(documents, collectOpenNotebookDocsByDocId());
  const extraProtected = collectUnsavedNewNotebookProtectedPageIds();
  return {
    graph,
    extraProtected,
    analysis: analyzePageDelete(docId, graph, extraProtected)
  };
}

function formatDeleteNotebookMessage(
  docName: string,
  deletableCount: number,
  keptCount: number
): string {
  const totalCount = deletableCount + keptCount;
  if (totalCount === 0) {
    return `Are you sure you want to permanently delete "${docName}"? This action cannot be undone.`;
  }
  const totalWord = totalCount === 1 ? 'subpage' : 'subpages';
  const keptSentence =
    keptCount > 0
      ? ` ${keptCount} ${keptCount === 1 ? 'subpage is' : 'subpages are'} linked or referenced by another notebook and will be kept.`
      : '';
  return `Are you sure you want to permanently delete "${docName}"? It has ${totalCount} ${totalWord}.${keptSentence} This action cannot be undone.`;
}

/**
 * Confirm and delete a notebook (with an unchecked "Also delete N subpages" option when it has exclusive subpages).
 * Re-runs delete analysis after confirmation and during the delete loop so pages referenced by newly synced
 * or edited surviving notebooks/tabs are spared, and newly added unconfirmed subpages are not deleted.
 */
export async function confirmAndDeleteNotebook(
  docId: string,
  docName: string,
  options: { fallbackTab?: { id: string } } = {}
): Promise<boolean> {
  const initial = analyzeNotebookDelete(docId);
  const confirmedDeletableIds = initial.analysis.deletableSubpageIds;
  const deletableCount = confirmedDeletableIds.length;
  const keptCount = initial.analysis.keptSubpageIds.length;
  const subWord = deletableCount === 1 ? 'subpage' : 'subpages';

  let alsoDeleteSubpages = false;
  const ok = await confirmHostDialog({
    title: 'Delete Notebook',
    message: formatDeleteNotebookMessage(docName, deletableCount, keptCount),
    confirmText: 'Delete',
    isDangerous: true,
    ...(deletableCount > 0
      ? {
          checkbox: {
            label: `Also delete ${deletableCount} ${subWord}`,
            onConfirm: checked => {
              alsoDeleteSubpages = checked;
            }
          }
        }
      : {})
  });
  if (!ok) return false;

  if (!alsoDeleteSubpages || deletableCount === 0) {
    await deleteHostCloudDocument(
      docId,
      options.fallbackTab ? { fallbackTabId: options.fallbackTab.id } : undefined
    );
    return true;
  }

  // Re-evaluate after confirmation: only cascade IDs in both the confirmed and fresh analyses.
  const fresh = analyzeNotebookDelete(docId);
  const freshDeletableSet = new Set(fresh.analysis.deletableSubpageIds);
  const freshKeptSet = new Set(fresh.analysis.keptSubpageIds);
  const cascadeIds = confirmedDeletableIds.filter(id => freshDeletableSet.has(id));
  const protectedSparedIds = new Set(confirmedDeletableIds.filter(id => freshKeptSet.has(id)));

  await deleteHostCloudDocument(
    docId,
    options.fallbackTab ? { fallbackTabId: options.fallbackTab.id } : undefined
  );

  const deletedCascadeIds = new Set<string>();
  for (let i = 0; i < cascadeIds.length; i += 1) {
    const subId = cascadeIds[i];
    const latest = analyzeNotebookDelete(docId);
    if (!latest.graph.docsById.has(subId)) continue;

    const protectedNow = findProtectedCandidateIds(
      docId,
      cascadeIds.slice(i),
      latest.graph,
      latest.extraProtected
    );
    if (protectedNow.has(subId)) {
      protectedSparedIds.add(subId);
      continue;
    }

    await deleteHostCloudDocument(subId);
    deletedCascadeIds.add(subId);
  }

  const remainingDocIds = new Set(getHostCloudDocuments().map(d => d.id));
  const sparedIds = confirmedDeletableIds.filter(
    id => !deletedCascadeIds.has(id) && remainingDocIds.has(id)
  );
  if (sparedIds.length > 0) {
    const count = sparedIds.length;
    const noun = count === 1 ? 'subpage' : 'subpages';
    const verb = count === 1 ? 'was' : 'were';
    const message =
      protectedSparedIds.size > 0
        ? `${count} ${noun} ${count === 1 ? 'is' : 'are'} now linked or referenced elsewhere and ${verb} kept.`
        : `${count} ${noun} ${verb} kept because the notebook changed before deletion.`;
    await alertHostDialog({
      title: 'Subpages Kept',
      message
    });
  }

  return true;
}
