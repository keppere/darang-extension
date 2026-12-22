import type { CloudDocument } from '@shared/types/document.types';
import type { ProseMirrorDoc, ProseMirrorNode } from '@ext/notebook/shared/notebookTypes';

export interface NotebookPageBreadcrumb {
  id: string;
  title: string;
}

export interface CollapsedBreadcrumbs {
  collapsed: boolean;
  leading: NotebookPageBreadcrumb[];
  middle: NotebookPageBreadcrumb[];
  trailing: NotebookPageBreadcrumb[];
}

export interface NotebookPageGraph {
  docsById: ReadonlyMap<string, CloudDocument>;
  childrenByParent: ReadonlyMap<string, readonly string[]>;
  parentsByChild: ReadonlyMap<string, readonly string[]>;
  linksBySource: ReadonlyMap<string, readonly string[]>;
}

export interface PageDeleteAnalysis {
  deletableSubpageIds: string[];
  keptSubpageIds: string[];
}

const CONFLICT_COPY_RE = / \(conflict \d{8}-\d{4}\)$/;

/** Whether a document name matches Darang's conflict-copy naming format. */
export function isConflictCopyName(name: string): boolean {
  return CONFLICT_COPY_RE.test(name);
}

type PageRefNodeType = 'pageBlock' | 'pageLink';

function collectPageRefsFromNodes(
  nodes: readonly ProseMirrorNode[] | undefined,
  nodeType: PageRefNodeType,
  seen: Set<string>,
  out: string[]
): void {
  if (!nodes) return;
  for (const node of nodes) {
    if (node.type === nodeType) {
      const rawId = node.attrs?.pageId;
      const pageId = typeof rawId === 'string' ? rawId.trim() : '';
      if (pageId && !seen.has(pageId)) {
        seen.add(pageId);
        out.push(pageId);
      }
      continue;
    }
    if (Array.isArray(node.content) && node.content.length > 0) {
      collectPageRefsFromNodes(node.content, nodeType, seen, out);
    }
  }
}

const docPageIdsCache = new WeakMap<ProseMirrorDoc, readonly string[]>();
const docPageLinkIdsCache = new WeakMap<ProseMirrorDoc, readonly string[]>();
const contentPageIdsCache = new Map<string, readonly string[]>();
const contentPageLinkIdsCache = new Map<string, readonly string[]>();
const MAX_CONTENT_CACHE_SIZE = 512;

function extractPageRefsFromDoc(
  doc: ProseMirrorDoc | null | undefined,
  nodeType: PageRefNodeType,
  cache: WeakMap<ProseMirrorDoc, readonly string[]>
): string[] {
  if (!doc || !Array.isArray(doc.content)) return [];
  const cached = cache.get(doc);
  if (cached) return [...cached];
  const seen = new Set<string>();
  const out: string[] = [];
  collectPageRefsFromNodes(doc.content, nodeType, seen, out);
  cache.set(doc, out);
  return [...out];
}

function extractPageRefsFromContent(
  content: string | null | undefined,
  nodeType: PageRefNodeType,
  docExtractor: (doc: ProseMirrorDoc | null | undefined) => string[],
  cache: Map<string, readonly string[]>
): string[] {
  if (!content || !content.includes(`"${nodeType}"`)) return [];
  const cached = cache.get(content);
  if (cached) return [...cached];

  let out: string[] = [];
  try {
    const parsed = JSON.parse(content) as { doc?: ProseMirrorDoc };
    if (parsed && typeof parsed === 'object' && parsed.doc) {
      out = docExtractor(parsed.doc);
    }
  } catch {
    out = [];
  }

  if (cache.size >= MAX_CONTENT_CACHE_SIZE) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(content, out);
  return [...out];
}

/** Extract unique child `pageId` references in document order from a v2 ProseMirror doc. */
export function extractPageIdsFromDoc(doc: ProseMirrorDoc | null | undefined): string[] {
  return extractPageRefsFromDoc(doc, 'pageBlock', docPageIdsCache);
}

/** Extract unique non-parent `pageLink` `pageId` references in document order from a v2 ProseMirror doc. */
export function extractPageLinkIdsFromDoc(doc: ProseMirrorDoc | null | undefined): string[] {
  return extractPageRefsFromDoc(doc, 'pageLink', docPageLinkIdsCache);
}

/** Extract unique child `pageId` references from a raw stored notebook JSON string. */
export function extractPageIdsFromContent(content: string | null | undefined): string[] {
  return extractPageRefsFromContent(
    content,
    'pageBlock',
    extractPageIdsFromDoc,
    contentPageIdsCache
  );
}

/** Extract unique non-parent `pageLink` `pageId` references from a raw stored notebook JSON string. */
export function extractPageLinkIdsFromContent(content: string | null | undefined): string[] {
  return extractPageRefsFromContent(
    content,
    'pageLink',
    extractPageLinkIdsFromDoc,
    contentPageLinkIdsCache
  );
}

/**
 * Derive parent-child page relations strictly from `pageBlock` nodes inside notebook documents,
 * and track non-parent `pageLink` references separately in `linksBySource`.
 * Optional `openDocsByDocId` overlays unsaved in-memory editor trees (or pre-extracted pageId lists)
 * over persisted `content`.
 */
export function buildNotebookPageGraph(
  documents: readonly CloudDocument[],
  openDocsByDocId?: ReadonlyMap<string, ProseMirrorDoc | readonly string[]>
): NotebookPageGraph {
  const docsById = new Map<string, CloudDocument>();
  const childrenByParent = new Map<string, string[]>();
  const parentsByChild = new Map<string, string[]>();
  const linksBySource = new Map<string, string[]>();

  for (const doc of documents) {
    if (doc.type !== 'notebook') continue;
    docsById.set(doc.id, doc);
  }

  for (const doc of docsById.values()) {
    const override = openDocsByDocId?.get(doc.id);
    const rawChildIds = override
      ? Array.isArray(override)
        ? override
        : extractPageIdsFromDoc(override as ProseMirrorDoc)
      : extractPageIdsFromContent(doc.content);
    const childIds = rawChildIds.filter(childId => childId !== doc.id);

    if (childIds.length > 0) {
      childrenByParent.set(doc.id, childIds);
      for (const childId of childIds) {
        const parents = parentsByChild.get(childId);
        if (parents) {
          if (!parents.includes(doc.id)) parents.push(doc.id);
        } else {
          parentsByChild.set(childId, [doc.id]);
        }
      }
    }

    const rawLinkIds =
      override && !Array.isArray(override)
        ? extractPageLinkIdsFromDoc(override as ProseMirrorDoc)
        : extractPageLinkIdsFromContent(doc.content);
    const linkIds = rawLinkIds.filter(linkId => linkId !== doc.id);
    if (linkIds.length > 0) {
      linksBySource.set(doc.id, linkIds);
    }
  }

  return { docsById, childrenByParent, parentsByChild, linksBySource };
}

/**
 * Return true if inserting a `pageBlock` pointing to `sourcePageId` inside `targetParentDocId`
 * would create a cycle (`sourcePageId === targetParentDocId`, or `targetParentDocId` is a descendant of `sourcePageId`).
 */
export function wouldCreatePageCycle(
  sourcePageId: string,
  targetParentDocId: string | undefined,
  graph: NotebookPageGraph
): boolean {
  if (!sourcePageId || !targetParentDocId) return false;
  if (sourcePageId === targetParentDocId) return true;

  // Walk upward through all parents of targetParentDocId (cycle-safe) to see if sourcePageId is an ancestor.
  const visited = new Set<string>([targetParentDocId]);
  const queue: string[] = [targetParentDocId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const parents = graph.parentsByChild.get(current);
    if (!parents) continue;
    for (const parentId of parents) {
      if (parentId === sourcePageId) return true;
      if (!visited.has(parentId)) {
        visited.add(parentId);
        queue.push(parentId);
      }
    }
  }

  return false;
}

/**
 * Pick the parent page for `childId` when multiple documents reference it (e.g. a conflict copy).
 * Prefers `preferredParentId` (the page the user came from), then a non-conflict parent, then first parent.
 */
export function selectPrimaryParentId(
  childId: string,
  graph: NotebookPageGraph,
  preferredParentId?: string
): string | undefined {
  const candidates = (graph.parentsByChild.get(childId) ?? []).filter(
    id => id !== childId && graph.docsById.has(id)
  );
  if (candidates.length === 0) return undefined;
  if (preferredParentId && candidates.includes(preferredParentId)) {
    return preferredParentId;
  }
  const nonConflict = candidates.find(id => {
    const doc = graph.docsById.get(id);
    return doc ? !isConflictCopyName(doc.name) : false;
  });
  return nonConflict ?? candidates[0];
}

/**
 * Build the cycle-safe ancestor breadcrumb chain (root first, immediate parent last) for `docId`.
 */
export function getBreadcrumbs(
  docId: string,
  graph: NotebookPageGraph,
  preferredParentByDocId?: ReadonlyMap<string, string>,
  liveTitleByDocId?: ReadonlyMap<string, string>
): NotebookPageBreadcrumb[] {
  if (!docId || !graph.docsById.has(docId)) return [];

  const ancestors: NotebookPageBreadcrumb[] = [];
  const visited = new Set<string>([docId]);
  let currentId = docId;

  while (true) {
    const preferred = preferredParentByDocId?.get(currentId);
    const parentId = selectPrimaryParentId(currentId, graph, preferred);
    if (!parentId || visited.has(parentId)) break;

    const parentDoc = graph.docsById.get(parentId);
    if (!parentDoc) break;

    visited.add(parentId);
    const liveTitle = liveTitleByDocId?.get(parentId);
    const title = (liveTitle !== undefined ? liveTitle : parentDoc.name).trim() || 'Untitled';
    ancestors.unshift({ id: parentId, title });
    currentId = parentId;
  }

  return ancestors;
}

/**
 * Collapse middle ancestors into an overflow bucket when nesting depth exceeds 3 ancestors.
 */
export function collapseBreadcrumbs(
  ancestors: readonly NotebookPageBreadcrumb[]
): CollapsedBreadcrumbs {
  if (ancestors.length <= 3) {
    return {
      collapsed: false,
      leading: [...ancestors],
      middle: [],
      trailing: []
    };
  }
  return {
    collapsed: true,
    leading: [ancestors[0]],
    middle: ancestors.slice(1, -1),
    trailing: [ancestors[ancestors.length - 1]]
  };
}

function collectProtectedCandidateIds(
  rootDocId: string,
  candidateSet: ReadonlySet<string>,
  graph: NotebookPageGraph,
  extraProtectedIds?: ReadonlySet<string>
): Set<string> {
  const survivingVisited = new Set<string>();
  const survivingQueue: string[] = [];
  const keptByExternalRef = new Set<string>();

  const markProtected = (targetId: string) => {
    if (targetId === rootDocId || !graph.docsById.has(targetId)) return;
    if (candidateSet.has(targetId)) {
      keptByExternalRef.add(targetId);
    }
    if (!survivingVisited.has(targetId)) {
      survivingVisited.add(targetId);
      survivingQueue.push(targetId);
    }
  };

  for (const docId of graph.docsById.keys()) {
    if (!candidateSet.has(docId)) {
      survivingVisited.add(docId);
      survivingQueue.push(docId);
    }
  }
  if (extraProtectedIds) {
    for (const id of extraProtectedIds) {
      markProtected(id);
    }
  }

  while (survivingQueue.length > 0) {
    const current = survivingQueue.shift()!;
    const children = graph.childrenByParent.get(current);
    if (children) {
      for (const childId of children) markProtected(childId);
    }
    const links = graph.linksBySource.get(current);
    if (links) {
      for (const linkedId of links) markProtected(linkedId);
    }
  }

  return keptByExternalRef;
}

/**
 * Given a set of remaining cascade-delete candidate IDs, return the subset that is now
 * protected by any surviving notebook (`pageBlock` or `pageLink`) or `extraProtectedIds`.
 */
export function findProtectedCandidateIds(
  rootDocId: string,
  candidateIds: readonly string[],
  graph: NotebookPageGraph,
  extraProtectedIds?: ReadonlySet<string>
): Set<string> {
  if (candidateIds.length === 0) return new Set();
  const candidateSet = new Set<string>([rootDocId, ...candidateIds]);
  return collectProtectedCandidateIds(rootDocId, candidateSet, graph, extraProtectedIds);
}

/**
 * Compute which descendant subpages belong exclusively to `rootDocId` (safe to cascade delete
 * when requested) vs which are still referenced by a `pageBlock` or `pageLink` in another
 * surviving notebook (must be kept). Links from notebooks inside the deleted subtree do not protect.
 */
export function analyzePageDelete(
  rootDocId: string,
  graph: NotebookPageGraph,
  extraProtectedIds?: ReadonlySet<string>
): PageDeleteAnalysis {
  const reachable: string[] = [];
  const visited = new Set<string>([rootDocId]);
  const queue: string[] = [rootDocId];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const children = graph.childrenByParent.get(current);
    if (!children) continue;
    for (const childId of children) {
      if (visited.has(childId) || !graph.docsById.has(childId)) continue;
      visited.add(childId);
      reachable.push(childId);
      queue.push(childId);
    }
  }

  if (reachable.length === 0) {
    return { deletableSubpageIds: [], keptSubpageIds: [] };
  }

  const candidateSet = new Set<string>([rootDocId, ...reachable]);
  const keptByExternalRef = collectProtectedCandidateIds(
    rootDocId,
    candidateSet,
    graph,
    extraProtectedIds
  );

  const deletableSubpageIds: string[] = [];
  const keptSubpageIds: string[] = [];
  for (const id of reachable) {
    if (keptByExternalRef.has(id)) {
      keptSubpageIds.push(id);
    } else {
      deletableSubpageIds.push(id);
    }
  }

  return { deletableSubpageIds, keptSubpageIds };
}
