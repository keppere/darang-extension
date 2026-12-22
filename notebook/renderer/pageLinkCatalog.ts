import type { CloudDocument, FolderTreeData } from '@shared/types/document.types';
import type { NotebookDocument } from '@ext/notebook/shared/notebookTypes';
import type { HostDocumentTab } from '@host/renderer/cloudDocuments';
import {
  buildNotebookPageGraph,
  extractPageIdsFromDoc,
  getBreadcrumbs,
  isConflictCopyName
} from '@ext/notebook/renderer/notebookPages';
import { isNotebookHostTab, notebookTabDocId } from '@ext/notebook/renderer/notebookTabRef';

export interface PageLinkCandidate {
  id: string;
  title: string;
  ancestorPath: string;
  isConflictCopy: boolean;
  updatedAt: string;
}

function buildFolderPath(docId: string, folderTree: FolderTreeData | null): string {
  if (!folderTree) return '';
  const folderById = new Map(folderTree.folders.map(folder => [folder.id, folder]));
  const parts: string[] = [];
  const visited = new Set<string>();
  let folderId = folderTree.documentMappings[docId] ?? null;

  while (folderId && !visited.has(folderId)) {
    visited.add(folderId);
    const folder = folderById.get(folderId);
    if (!folder) break;
    if (folder.name.trim()) parts.unshift(folder.name.trim());
    folderId = folder.parentId;
  }

  return parts.join(' › ');
}

/**
 * Build searchable page-link candidates for all notebooks in the workspace except `currentDocId`,
 * including live open-tab titles, cycle-safe ancestor paths, and conflict-copy flags.
 */
export function buildPageLinkCandidates(
  documents: readonly CloudDocument[],
  openTabs: readonly HostDocumentTab[],
  notebooks: Readonly<Record<string, NotebookDocument | undefined>>,
  currentDocId: string | undefined,
  folderTree: FolderTreeData | null = null
): PageLinkCandidate[] {
  const openPageIdsByDocId = new Map<string, readonly string[]>();
  const liveTitlesByDocId = new Map<string, string>();

  for (const tab of openTabs) {
    if (!isNotebookHostTab(tab)) continue;
    const docId = notebookTabDocId(tab);
    if (!docId) continue;
    const nb = notebooks[tab.id];
    if (nb) {
      openPageIdsByDocId.set(docId, extractPageIdsFromDoc(nb.doc));
      liveTitlesByDocId.set(docId, nb.title);
    } else if (tab.title) {
      liveTitlesByDocId.set(docId, tab.title);
    }
  }

  const graph = buildNotebookPageGraph(documents, openPageIdsByDocId);
  const candidates: PageLinkCandidate[] = [];

  for (const doc of documents) {
    if (doc.type !== 'notebook' || doc.id === currentDocId) continue;
    const rawTitle = liveTitlesByDocId.get(doc.id) ?? doc.name;
    const title = rawTitle.trim() || 'Untitled';
    const ancestors = getBreadcrumbs(doc.id, graph, undefined, liveTitlesByDocId);
    const ancestorPath =
      ancestors.length > 0
        ? ancestors.map(item => item.title).join(' › ')
        : buildFolderPath(doc.id, folderTree);
    const isConflictCopy = isConflictCopyName(title) || isConflictCopyName(doc.name);

    candidates.push({
      id: doc.id,
      title,
      ancestorPath,
      isConflictCopy,
      updatedAt: doc.updatedAt
    });
  }

  candidates.sort((a, b) => {
    if (a.isConflictCopy !== b.isConflictCopy) return a.isConflictCopy ? 1 : -1;
    const titleCmp = a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
    if (titleCmp !== 0) return titleCmp;
    return a.ancestorPath.localeCompare(b.ancestorPath, undefined, { sensitivity: 'base' });
  });

  return candidates;
}

function scoreTitleMatch(title: string, normalizedQuery: string): number {
  const lower = title.toLowerCase();
  if (lower === normalizedQuery) return 0;
  if (lower.startsWith(normalizedQuery)) return 1;
  if (lower.split(/[\s/_-]+/).some(word => word.startsWith(normalizedQuery))) return 2;
  if (lower.includes(normalizedQuery)) return 3;
  return -1;
}

/** Filter and rank page-link candidates by title while preserving non-conflict priority. */
export function filterPageLinkCandidates(
  candidates: readonly PageLinkCandidate[],
  query: string
): PageLinkCandidate[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [...candidates];

  const scored: Array<{ candidate: PageLinkCandidate; score: number }> = [];
  for (const candidate of candidates) {
    const score = scoreTitleMatch(candidate.title, normalized);
    if (score >= 0) scored.push({ candidate, score });
  }

  scored.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    if (a.candidate.isConflictCopy !== b.candidate.isConflictCopy) {
      return a.candidate.isConflictCopy ? 1 : -1;
    }
    const titleCmp = a.candidate.title.localeCompare(b.candidate.title, undefined, {
      sensitivity: 'base'
    });
    if (titleCmp !== 0) return titleCmp;
    return a.candidate.ancestorPath.localeCompare(b.candidate.ancestorPath, undefined, {
      sensitivity: 'base'
    });
  });

  return scored.map(entry => entry.candidate);
}
