import { describe, expect, it, vi } from 'vitest';
import type { CloudDocument } from '@shared/types/document.types';
import type { ProseMirrorDoc } from '@ext/notebook/shared/notebookTypes';
import {
  analyzePageDelete,
  buildNotebookPageGraph,
  collapseBreadcrumbs,
  extractPageIdsFromContent,
  extractPageIdsFromDoc,
  extractPageLinkIdsFromContent,
  extractPageLinkIdsFromDoc,
  findProtectedCandidateIds,
  getBreadcrumbs,
  isConflictCopyName,
  wouldCreatePageCycle
} from './notebookPages';

function makeDoc(
  id: string,
  name: string,
  pageIds: string[] = [],
  linkIds: string[] = []
): CloudDocument {
  const nodes: ProseMirrorDoc['content'] = [
    ...pageIds.map(pageId => ({ type: 'pageBlock', attrs: { pageId, title: pageId } })),
    ...linkIds.map(pageId => ({ type: 'pageLink', attrs: { pageId, title: pageId } }))
  ];
  const content: ProseMirrorDoc = {
    type: 'doc',
    content: nodes.length > 0 ? nodes : [{ type: 'paragraph' }]
  };
  return {
    id,
    userId: 'u1',
    name,
    type: 'notebook',
    content: JSON.stringify({
      version: 2,
      title: name,
      doc: content,
      createdAt: '2026-11-27T00:00:00.000Z',
      updatedAt: '2026-11-27T00:00:00.000Z'
    }),
    createdAt: '2026-11-27T00:00:00.000Z',
    updatedAt: '2026-11-27T00:00:00.000Z'
  };
}

describe('notebookPages', () => {
  it('extracts pageIds from docs and raw JSON safely', () => {
    expect(extractPageIdsFromContent('')).toEqual([]);
    expect(extractPageIdsFromContent('not-json{"pageBlock"')).toEqual([]);
    expect(
      extractPageIdsFromDoc({
        type: 'doc',
        content: [
          { type: 'pageBlock', attrs: { pageId: 'p1', title: 'One' } },
          {
            type: 'blockquote',
            content: [{ type: 'pageBlock', attrs: { pageId: 'p2', title: 'Two' } }]
          },
          { type: 'pageBlock', attrs: { pageId: 'p1', title: 'Duplicate' } }
        ]
      })
    ).toEqual(['p1', 'p2']);
  });

  it('builds breadcrumbs and prefers viaParentDocId then non-conflict parent', () => {
    const root = makeDoc('root', 'Root', ['parent', 'parent-conflict']);
    const parent = makeDoc('parent', 'Parent', ['child']);
    const conflict = makeDoc('parent-conflict', 'Parent (conflict 20261127-0100)', ['child']);
    const child = makeDoc('child', 'Child');

    expect(isConflictCopyName(conflict.name)).toBe(true);
    expect(isConflictCopyName(parent.name)).toBe(false);

    const graph = buildNotebookPageGraph([root, conflict, parent, child]);

    // Without viaParent, prefers non-conflict parent.
    expect(getBreadcrumbs('child', graph)).toEqual([
      { id: 'root', title: 'Root' },
      { id: 'parent', title: 'Parent' }
    ]);

    // With viaParent pointing to the conflict copy, prefers the conflict copy the user came from.
    const preferred = new Map([['child', 'parent-conflict']]);
    expect(getBreadcrumbs('child', graph, preferred)).toEqual([
      { id: 'root', title: 'Root' },
      { id: 'parent-conflict', title: 'Parent (conflict 20261127-0100)' }
    ]);
  });

  it('collapses middle ancestors when depth > 3 and guards against cycles', () => {
    const docs = [
      makeDoc('a', 'A', ['b']),
      makeDoc('b', 'B', ['c']),
      makeDoc('c', 'C', ['d']),
      makeDoc('d', 'D', ['e']),
      makeDoc('e', 'E', ['a']) // sync cycle back to A
    ];
    const graph = buildNotebookPageGraph(docs);

    const trail = getBreadcrumbs('e', graph);
    expect(trail.map(x => x.id)).toEqual(['a', 'b', 'c', 'd']);

    const collapsed = collapseBreadcrumbs(trail);
    expect(collapsed.collapsed).toBe(true);
    expect(collapsed.leading.map(x => x.id)).toEqual(['a']);
    expect(collapsed.middle.map(x => x.id)).toEqual(['b', 'c']);
    expect(collapsed.trailing.map(x => x.id)).toEqual(['d']);

    expect(collapseBreadcrumbs(trail.slice(0, 3)).collapsed).toBe(false);
  });

  it('detects self-links and ancestor cycles on paste', () => {
    const graph = buildNotebookPageGraph([
      makeDoc('a', 'A', ['b']),
      makeDoc('b', 'B', ['c']),
      makeDoc('c', 'C'),
      makeDoc('x', 'X')
    ]);

    expect(wouldCreatePageCycle('a', 'a', graph)).toBe(true);
    expect(wouldCreatePageCycle('a', 'b', graph)).toBe(true);
    expect(wouldCreatePageCycle('a', 'c', graph)).toBe(true);
    expect(wouldCreatePageCycle('c', 'a', graph)).toBe(false);
    expect(wouldCreatePageCycle('x', 'c', graph)).toBe(false);
  });

  it('analyzes subpage deletion and keeps subpages referenced by surviving notebooks', () => {
    const docs = [
      makeDoc('p', 'Parent', ['c1', 'c2']),
      makeDoc('c1', 'Exclusive Child', ['g1']),
      makeDoc('g1', 'Exclusive Grandchild'),
      makeDoc('c2', 'Shared Child', ['g2']),
      makeDoc('g2', 'Under Shared'),
      makeDoc('other', 'Other Surviving', ['c2'])
    ];
    const graph = buildNotebookPageGraph(docs);

    const analysis = analyzePageDelete('p', graph);
    expect(analysis.deletableSubpageIds).toEqual(['c1', 'g1']);
    expect(analysis.keptSubpageIds).toEqual(['c2', 'g2']);
  });

  it('terminates cleanly on cycles during delete analysis', () => {
    const graph = buildNotebookPageGraph([makeDoc('p', 'P', ['c']), makeDoc('c', 'C', ['p'])]);
    expect(analyzePageDelete('p', graph)).toEqual({
      deletableSubpageIds: ['c'],
      keptSubpageIds: []
    });
  });

  it('memoizes extractPageIdsFromContent so repeated calls on unchanged content skip JSON.parse', () => {
    const doc = makeDoc('cached-doc', 'Cached', ['child-x']);
    const parseSpy = vi.spyOn(JSON, 'parse');

    expect(extractPageIdsFromContent(doc.content)).toEqual(['child-x']);
    expect(extractPageIdsFromContent(doc.content)).toEqual(['child-x']);
    expect(extractPageIdsFromContent(doc.content)).toEqual(['child-x']);
    expect(parseSpy).toHaveBeenCalledTimes(1);

    parseSpy.mockRestore();
  });

  it('treats pageLink as non-parent: never creates parent/child, breadcrumbs, cycles, or subpage counts', () => {
    const a = makeDoc('a', 'A', [], ['b']);
    const b = makeDoc('b', 'B', ['c']);
    const c = makeDoc('c', 'C', [], ['a']);
    const graph = buildNotebookPageGraph([a, b, c]);

    expect(extractPageIdsFromContent(a.content)).toEqual([]);
    expect(extractPageLinkIdsFromContent(a.content)).toEqual(['b']);
    expect(
      extractPageLinkIdsFromDoc({
        type: 'doc',
        content: [
          { type: 'pageBlock', attrs: { pageId: 'child-1', title: 'Child' } },
          { type: 'pageLink', attrs: { pageId: 'link-1', title: 'Link' } }
        ]
      })
    ).toEqual(['link-1']);

    // B has no parent (A only has a pageLink to B, not a pageBlock).
    expect(getBreadcrumbs('b', graph)).toEqual([]);
    // C's breadcrumb is only B, never A.
    expect(getBreadcrumbs('c', graph)).toEqual([{ id: 'b', title: 'B' }]);
    // C linking back to A does not create a pageBlock cycle.
    expect(wouldCreatePageCycle('b', 'a', graph)).toBe(false);
    // Deleting A has 0 subpages (B is linked, not a child).
    expect(analyzePageDelete('a', graph)).toEqual({
      deletableSubpageIds: [],
      keptSubpageIds: []
    });
  });

  it('protects subpages linked by surviving notebooks or unsaved tabs, while links inside the deleted subtree do not protect', () => {
    const docs = [
      makeDoc('p', 'Parent', ['c1', 'c2', 'c3'], ['external']),
      makeDoc('c1', 'Protected By Link', ['g1']),
      makeDoc('g1', 'Grandchild Under Protected'),
      makeDoc('c2', 'Deleted Child A', [], ['c3']),
      makeDoc('c3', 'Deleted Child B'),
      makeDoc('survivor', 'Survivor', [], ['c1']),
      makeDoc('external', 'External Linked Page')
    ];
    const graph = buildNotebookPageGraph(docs);

    const analysis = analyzePageDelete('p', graph);
    // c1 and g1 are kept because survivor links to c1; external is not a subpage;
    // c2 -> c3 link inside the deleted subtree does NOT protect c3.
    expect(analysis.deletableSubpageIds).toEqual(['c2', 'c3']);
    expect(analysis.keptSubpageIds).toEqual(['c1', 'g1']);

    // An unsaved open tab linking to c3 also protects c3.
    const withUnsaved = analyzePageDelete('p', graph, new Set(['c3']));
    expect(withUnsaved.deletableSubpageIds).toEqual(['c2']);
    expect(withUnsaved.keptSubpageIds).toEqual(['c1', 'c3', 'g1']);

    // Mid-loop check: once c1 is protected by survivor, c1 -> g1 is transitively protected too,
    // while c2 -> c3 inside remaining candidates stays unprotected.
    expect(findProtectedCandidateIds('p', ['c1', 'g1', 'c2', 'c3'], graph)).toEqual(
      new Set(['c1', 'g1'])
    );
  });
});
