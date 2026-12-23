import { describe, expect, it } from 'vitest';
import type { CloudDocument, FolderTreeData } from '@shared/types/document.types';
import { createEmptyNotebookV2 } from '@ext/notebook/shared/notebookDocument';
import {
  buildPageLinkCandidates,
  filterPageLinkCandidates
} from '@ext/notebook/renderer/pageLinkCatalog';

function makeNb(id: string, name: string, childIds: string[] = []): CloudDocument {
  return {
    id,
    userId: 'u1',
    name,
    type: 'notebook',
    content: JSON.stringify({
      version: 2,
      title: name,
      doc: {
        type: 'doc',
        content:
          childIds.length > 0
            ? childIds.map(pageId => ({ type: 'pageBlock', attrs: { pageId, title: pageId } }))
            : [{ type: 'paragraph' }]
      },
      createdAt: '2026-11-27T00:00:00.000Z',
      updatedAt: '2026-11-27T00:00:00.000Z'
    }),
    createdAt: '2026-11-27T00:00:00.000Z',
    updatedAt: '2026-11-27T00:00:00.000Z'
  };
}

describe('pageLinkCatalog', () => {
  it('excludes currentDocId, includes ancestor paths & folder paths, marks conflict copies, and resolves live titles', () => {
    const docs: CloudDocument[] = [
      makeNb('root-a', 'Engineering', ['notes-a']),
      makeNb('root-b', 'Product', ['notes-b']),
      makeNb('notes-a', 'Notes'),
      makeNb('notes-b', 'Notes'),
      makeNb('conflict-1', 'Notes (conflict 20261127-0100)'),
      makeNb('folder-note', 'Runbook'),
      {
        id: 'q1',
        userId: 'u1',
        name: 'Ignore Query',
        type: 'query',
        content: 'SELECT 1',
        createdAt: '',
        updatedAt: ''
      }
    ];
    const folderTree: FolderTreeData = {
      folders: [{ id: 'f1', name: 'Ops Folder', parentId: null, kind: 'notebook' }],
      documentMappings: { 'folder-note': 'f1' }
    };
    const nb = createEmptyNotebookV2('Notes Live');

    const candidates = buildPageLinkCandidates(
      docs,
      [
        {
          id: 'tab-1',
          title: 'Notes Live',
          connectionId: '',
          cloudDocumentId: 'notes-a',
          extension: { kind: 'notebook', payload: { docId: 'notes-a' } }
        }
      ],
      { 'tab-1': nb },
      'root-a',
      folderTree
    );

    expect(candidates.some(c => c.id === 'root-a' || c.id === 'q1')).toBe(false);
    expect(candidates.find(c => c.id === 'notes-a')).toMatchObject({
      title: 'Notes Live',
      ancestorPath: 'Engineering',
      isConflictCopy: false
    });
    expect(candidates.find(c => c.id === 'notes-b')).toMatchObject({
      title: 'Notes',
      ancestorPath: 'Product',
      isConflictCopy: false
    });
    expect(candidates.find(c => c.id === 'folder-note')?.ancestorPath).toBe('Ops Folder');

    const conflictItem = candidates.find(c => c.id === 'conflict-1');
    expect(conflictItem?.isConflictCopy).toBe(true);
    // Conflict copies sort after normal items.
    expect(candidates[candidates.length - 1]?.id).toBe('conflict-1');

    const filtered = filterPageLinkCandidates(candidates, 'notes');
    expect(filtered.map(c => c.id)).toEqual(['notes-b', 'notes-a', 'conflict-1']);
  });
});
