// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  const handler: ProxyHandler<object> = {
    get: (_target, prop) => {
      if (prop === 'then') return undefined;
      return new Proxy(() => Promise.resolve(null), handler);
    }
  };
  w.window.electron = new Proxy({}, handler);
});

const deleteDocApiMock = vi.fn().mockResolvedValue({ success: true });
const createDocApiMock = vi.fn();
const updateDocApiMock = vi.fn();

vi.mock('@renderer/bridge/api', () => ({
  api: {
    sync: {
      loadTabs: vi.fn().mockResolvedValue(null),
      saveTabs: vi.fn().mockResolvedValue(undefined),
      clearTempOutput: vi.fn().mockResolvedValue(undefined),
      deleteDocument: (id: string) => deleteDocApiMock(id),
      createDocument: (...args: unknown[]) => createDocApiMock(...args),
      updateDocument: (...args: unknown[]) => updateDocApiMock(...args)
    },
    query: {
      releaseSession: vi.fn().mockResolvedValue(undefined)
    }
  },
  invoke: async (p: unknown) => p
}));

vi.mock('@ext/notebook/renderer/notebookFileApi', () => ({
  notebookFileApi: {
    save: vi.fn().mockResolvedValue(undefined)
  }
}));

import type { CloudDocument } from '@shared/types/document.types';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';
import { activateRendererExtensions } from '@host/renderer/lifecycle';
import {
  cancelNotebookAutosave,
  hasPendingNotebookAutosave,
  scheduleNotebookAutosave
} from './notebookAutosave';
import { createEmptyNotebookV2, serializeNotebookV2 } from '@ext/notebook/shared/notebookDocument';
import { confirmAndDeleteNotebook } from './notebookDelete';
import {
  createChildPageForTab,
  flushParentAndOpenChildPage,
  handleOrphanedChildPage,
  navigateNotebookHistory,
  openLinkedPageFromTab
} from './notebookPageActions';

const { RENDERER_EXTENSIONS } = await import('@ext/registry/rendererPackaged');

const { useCloudStore } = await import('@renderer/store/cloud.store');
const { useDialogStore } = await import('@renderer/store/dialog.store');
const { useTabsStore } = await import('@renderer/store/tabs.store');
activateRendererExtensions(RENDERER_EXTENSIONS);

function makeNbDoc(id: string, name: string, pageIds: string[] = []): CloudDocument {
  const doc = {
    version: 2 as const,
    title: name,
    doc: {
      type: 'doc' as const,
      content:
        pageIds.length > 0
          ? pageIds.map(pageId => ({ type: 'pageBlock', attrs: { pageId, title: pageId } }))
          : [{ type: 'paragraph' }]
    },
    createdAt: '2026-11-27T00:00:00.000Z',
    updatedAt: '2026-11-27T00:00:00.000Z'
  };
  return {
    id,
    userId: 'u1',
    name,
    type: 'notebook',
    content: JSON.stringify(doc),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt
  };
}

describe('notebookPageActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useCloudStore.setState({
      documents: [],
      hasLoaded: true,
      folderTree: null,
      sortOrders: {},
      error: null
    });
    useNotebookStore.setState({
      notebooks: {},
      savedHashes: {},
      loadErrors: {},
      saveErrors: {},
      editorStates: {},
      pendingTitleFocusTabIds: {},
      navHistory: {},
      navEpochs: {}
    });
    useTabsStore.setState({ tabs: [], activeTabId: null });
  });

  afterEach(() => {
    for (const tab of useTabsStore.getState().tabs) {
      cancelNotebookAutosave(tab.id);
    }
    vi.restoreAllMocks();
  });

  it('saves an unsaved parent notebook before creating a child page and opens child with title focus requested', async () => {
    const parentTabId = useTabsStore
      .getState()
      .openExtensionTab('notebook', {}, { title: 'Draft Parent' });
    useNotebookStore.getState().createNotebook(parentTabId, 'Draft Parent');
    useNotebookStore.getState().setNotebookDoc(parentTabId, {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Parent intro' }] }]
    });

    let seq = 1;
    createDocApiMock.mockImplementation(async (name: string, type: string, content: string) => ({
      id: `doc-${seq++}`,
      userId: 'u1',
      name,
      type,
      content,
      createdAt: '2026-11-27T00:00:00.000Z',
      updatedAt: '2026-11-27T00:00:00.000Z'
    }));
    updateDocApiMock.mockImplementation(async (id: string, name?: string, content = '') => ({
      id,
      userId: 'u1',
      name: name ?? 'Draft Parent',
      type: 'notebook',
      content,
      createdAt: '2026-11-27T00:00:00.000Z',
      updatedAt: '2026-11-27T00:01:00.000Z'
    }));

    const created = await createChildPageForTab(parentTabId);
    expect(created).toEqual({ pageId: 'doc-2', title: 'Untitled' });

    const parentTab = useTabsStore.getState().tabs.find(t => t.id === parentTabId);
    expect(parentTab?.cloudDocumentId).toBe('doc-1');

    // Simulate inserting pageBlock into parent doc, then flush & open child in the same tab.
    useNotebookStore.getState().setNotebookDoc(parentTabId, {
      type: 'doc',
      content: [{ type: 'pageBlock', attrs: { pageId: 'doc-2', title: 'Untitled' } }]
    });
    const opened = await flushParentAndOpenChildPage(parentTabId, 'doc-2');
    expect(opened).toBe(true);
    expect(updateDocApiMock).toHaveBeenCalledWith(
      'doc-1',
      undefined,
      expect.stringContaining('"pageId":"doc-2"'),
      undefined,
      undefined,
      expect.not.stringContaining('"pageId":"doc-2"')
    );

    expect(useTabsStore.getState().tabs).toHaveLength(1);
    const activeTab = useTabsStore
      .getState()
      .tabs.find(t => t.id === useTabsStore.getState().activeTabId);
    expect(activeTab?.id).toBe(parentTabId);
    expect(activeTab?.cloudDocumentId).toBe('doc-2');
    expect(activeTab?.viaParentDocId).toBe('doc-1');
    expect(useNotebookStore.getState().navHistory[parentTabId]).toEqual({
      entries: [{ docId: 'doc-1' }, { docId: 'doc-2', viaParentDocId: 'doc-1' }],
      index: 1
    });
    expect(useNotebookStore.getState().navEpochs[parentTabId]).toBe(1);
    expect(useNotebookStore.getState().consumeTitleFocus(activeTab!.id)).toBe(true);
    expect(useNotebookStore.getState().consumeTitleFocus(activeTab!.id)).toBe(false);
  });

  it('refuses creating child pages inside a .dnb file tab', async () => {
    const tabId = useTabsStore
      .getState()
      .openExtensionTab(
        'notebook',
        { filePath: '/tmp/file.dnb' },
        { title: 'File Note', filePath: '/tmp/file.dnb' }
      );
    useNotebookStore.getState().loadNotebook(tabId, createEmptyNotebookV2('File Note'));

    const created = await createChildPageForTab(tabId);
    expect(created).toBeNull();
    expect(createDocApiMock).not.toHaveBeenCalled();
  });

  it('flushes dirty source tab and navigates in-place even when child is open in another tab, while newTab: true focuses existing tab', async () => {
    const parentDoc = makeNbDoc('p1', 'Parent', ['c1']);
    const childDoc = makeNbDoc('c1', 'Child');
    useCloudStore.setState({ documents: [parentDoc, childDoc] });

    const pTabId = useTabsStore
      .getState()
      .openCloudDocumentTab(parentDoc.id, parentDoc.name, 'notebook', parentDoc.content);
    const cTabId = useTabsStore
      .getState()
      .openCloudDocumentTab(childDoc.id, childDoc.name, 'notebook', childDoc.content);
    useTabsStore.getState().setActiveTab(pTabId);

    const parsedParent = JSON.parse(parentDoc.content) as ReturnType<typeof createEmptyNotebookV2>;
    useNotebookStore.getState().loadNotebook(pTabId, parsedParent);
    useNotebookStore.getState().setNotebookDoc(pTabId, {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'edited before switch' }] },
        { type: 'pageBlock', attrs: { pageId: 'c1', title: 'Child' } }
      ]
    });
    scheduleNotebookAutosave(pTabId);

    updateDocApiMock.mockResolvedValueOnce({
      ...parentDoc,
      content: serializeNotebookV2(useNotebookStore.getState().notebooks[pTabId]!),
      updatedAt: '2026-11-27T00:02:00.000Z'
    });

    // Plain click opens c1 in pTabId (current tab), NOT jumping focus to cTabId.
    const ok = await openLinkedPageFromTab(pTabId, 'c1');
    expect(ok).toBe(true);
    expect(updateDocApiMock).toHaveBeenCalledTimes(1);
    expect(hasPendingNotebookAutosave(pTabId)).toBe(false);
    expect(useTabsStore.getState().activeTabId).toBe(pTabId);
    expect(useTabsStore.getState().tabs.find(t => t.id === pTabId)?.cloudDocumentId).toBe('c1');
    expect(useTabsStore.getState().tabs.find(t => t.id === pTabId)?.viaParentDocId).toBe('p1');
    expect(useTabsStore.getState().tabs.find(t => t.id === cTabId)?.cloudDocumentId).toBe('c1');

    // Back in pTabId returns pTabId to p1 in-place while cTabId remains open on c1.
    expect(await navigateNotebookHistory(pTabId, 'back')).toBe(true);
    expect(useTabsStore.getState().activeTabId).toBe(pTabId);
    expect(useTabsStore.getState().tabs.find(t => t.id === pTabId)?.cloudDocumentId).toBe('p1');
    expect(useTabsStore.getState().tabs.find(t => t.id === cTabId)?.cloudDocumentId).toBe('c1');

    // Ctrl+click (newTab: true) focuses the already-open cTabId without creating a 3rd tab.
    expect(await openLinkedPageFromTab(pTabId, 'c1', { newTab: true })).toBe(true);
    expect(useTabsStore.getState().activeTabId).toBe(cTabId);
    expect(useTabsStore.getState().tabs).toHaveLength(2);
    expect(useTabsStore.getState().tabs.find(t => t.id === cTabId)?.viaParentDocId).toBe('p1');
  });

  it('flushes dirty sibling tab before plain-clicking its page from another tab so latest edits appear', async () => {
    const parentDoc = makeNbDoc('p1', 'Parent', ['c1']);
    const childDoc = makeNbDoc('c1', 'Child');
    useCloudStore.setState({ documents: [parentDoc, childDoc] });

    const pTabId = useTabsStore
      .getState()
      .openCloudDocumentTab(parentDoc.id, parentDoc.name, 'notebook', parentDoc.content);
    const cTabId = useTabsStore
      .getState()
      .openCloudDocumentTab(childDoc.id, childDoc.name, 'notebook', childDoc.content);
    useNotebookStore
      .getState()
      .loadNotebook(
        pTabId,
        JSON.parse(parentDoc.content) as ReturnType<typeof createEmptyNotebookV2>
      );
    useNotebookStore
      .getState()
      .loadNotebook(
        cTabId,
        JSON.parse(childDoc.content) as ReturnType<typeof createEmptyNotebookV2>
      );

    useNotebookStore.getState().setNotebookDoc(cTabId, {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Latest sibling edit' }] }]
    });
    updateDocApiMock.mockResolvedValueOnce({
      ...childDoc,
      content: serializeNotebookV2(useNotebookStore.getState().notebooks[cTabId]!),
      updatedAt: '2026-11-27T00:03:00.000Z'
    });

    useTabsStore.getState().setActiveTab(pTabId);
    expect(await openLinkedPageFromTab(pTabId, 'c1')).toBe(true);
    expect(updateDocApiMock).toHaveBeenCalledTimes(1);
    expect(useTabsStore.getState().activeTabId).toBe(pTabId);
    expect(JSON.stringify(useNotebookStore.getState().getDocument(pTabId)?.doc)).toContain(
      'Latest sibling edit'
    );
  });

  it('offers unchecked subpage delete checkbox, keeps shared subpages, and only deletes subpages when checked', async () => {
    const p = makeNbDoc('p', 'Parent', ['c1', 'c2']);
    const c1 = makeNbDoc('c1', 'Only Child');
    const c2 = makeNbDoc('c2', 'Shared Child');
    const other = makeNbDoc('other', 'Other', ['c2']);
    useCloudStore.setState({ documents: [p, c1, c2, other] });

    // Case 1: User leaves checkbox unchecked -> deletes only parent, keeps c1 and c2.
    const confirmSpy = vi
      .spyOn(useDialogStore.getState(), 'confirm')
      .mockImplementationOnce(async opts => {
        expect(typeof opts).toBe('object');
        if (typeof opts === 'object') {
          expect(opts.checkbox?.label).toBe('Also delete 1 subpage');
          expect(opts.message).toContain('1 subpage');
          opts.checkbox?.onConfirm(false);
        }
        return true;
      });

    const deleted1 = await confirmAndDeleteNotebook('p', 'Parent');
    expect(deleted1).toBe(true);
    expect(deleteDocApiMock).toHaveBeenCalledTimes(1);
    expect(deleteDocApiMock).toHaveBeenCalledWith('p');

    // Case 2: Re-seed and check the box -> deletes p and c1, keeps c2 (referenced by other).
    deleteDocApiMock.mockClear();
    useCloudStore.setState({ documents: [p, c1, c2, other] });
    confirmSpy.mockImplementationOnce(async opts => {
      if (typeof opts === 'object') {
        opts.checkbox?.onConfirm(true);
      }
      return true;
    });

    const deleted2 = await confirmAndDeleteNotebook('p', 'Parent');
    expect(deleted2).toBe(true);
    expect(deleteDocApiMock).toHaveBeenCalledTimes(2);
    expect(deleteDocApiMock).toHaveBeenNthCalledWith(1, 'p');
    expect(deleteDocApiMock).toHaveBeenNthCalledWith(2, 'c1');
    expect(useCloudStore.getState().documents.map(d => d.id)).toEqual(['c2', 'other']);
  });

  it('handleOrphanedChildPage links child onto open parent tab after editor unmount, or deletes orphan if parent tab closed', async () => {
    const parentDoc = makeNbDoc('p-open', 'Parent Open');
    const child1 = makeNbDoc('c-orphan-1', 'Untitled');
    const child2 = makeNbDoc('c-orphan-2', 'Untitled');
    useCloudStore.setState({ documents: [parentDoc, child1, child2] });

    const pTabId = useTabsStore
      .getState()
      .openCloudDocumentTab(parentDoc.id, parentDoc.name, 'notebook', parentDoc.content);
    useNotebookStore
      .getState()
      .loadNotebook(
        pTabId,
        JSON.parse(parentDoc.content) as ReturnType<typeof createEmptyNotebookV2>
      );

    updateDocApiMock.mockResolvedValueOnce({
      ...parentDoc,
      content: 'updated',
      updatedAt: '2026-11-27T00:02:00.000Z'
    });

    // Parent tab still open (e.g. hot-tab eviction): attaches pageBlock in store & flushes.
    await handleOrphanedChildPage(pTabId, { pageId: 'c-orphan-1', title: 'Untitled' });
    expect(JSON.stringify(useNotebookStore.getState().notebooks[pTabId]?.doc)).toContain(
      'c-orphan-1'
    );
    expect(updateDocApiMock).toHaveBeenCalledWith(
      'p-open',
      undefined,
      expect.stringContaining('c-orphan-1'),
      undefined,
      undefined,
      expect.not.stringContaining('c-orphan-1')
    );
    expect(deleteDocApiMock).not.toHaveBeenCalled();

    // Parent tab closed mid-flight: deletes the orphaned child document cleanly.
    await handleOrphanedChildPage('closed-parent-tab', {
      pageId: 'c-orphan-2',
      title: 'Untitled'
    });
    expect(deleteDocApiMock).toHaveBeenCalledWith('c-orphan-2');
    expect(useCloudStore.getState().documents.some(d => d.id === 'c-orphan-2')).toBe(false);
  });

  it('opening via a pageLink never sets or overwrites viaParentDocId on target tab', async () => {
    const parentDoc = makeNbDoc('p1', 'Parent', ['c1']);
    const childDoc = makeNbDoc('c1', 'Child');
    const linkerDoc = makeNbDoc('linker', 'Linker');
    useCloudStore.setState({ documents: [parentDoc, childDoc, linkerDoc] });

    const linkerTabId = useTabsStore
      .getState()
      .openCloudDocumentTab(linkerDoc.id, linkerDoc.name, 'notebook', linkerDoc.content);
    useTabsStore.getState().setActiveTab(linkerTabId);

    // 1. Opening closed child through a pageLink navigates in-place without recording linker as viaParentDocId.
    await openLinkedPageFromTab(linkerTabId, 'c1', { recordViaParent: false });
    const childTab = useTabsStore.getState().tabs.find(t => t.cloudDocumentId === 'c1');
    expect(childTab?.id).toBe(linkerTabId);
    expect(childTab?.viaParentDocId).toBeUndefined();

    // 2. If child was opened via parent in another tab, opening it via linker link (same tab or newTab: true) never sets or overwrites viaParentDocId.
    expect(await navigateNotebookHistory(linkerTabId, 'back')).toBe(true);
    const pTabId = useTabsStore
      .getState()
      .openCloudDocumentTab(parentDoc.id, parentDoc.name, 'notebook', parentDoc.content);
    await openLinkedPageFromTab(pTabId, 'c1');
    expect(useTabsStore.getState().tabs.find(t => t.id === pTabId)?.viaParentDocId).toBe('p1');

    await openLinkedPageFromTab(linkerTabId, 'c1', { recordViaParent: false, newTab: true });
    expect(useTabsStore.getState().tabs.find(t => t.id === pTabId)?.viaParentDocId).toBe('p1');

    await openLinkedPageFromTab(linkerTabId, 'c1', { recordViaParent: false });
    expect(
      useTabsStore.getState().tabs.find(t => t.id === linkerTabId)?.viaParentDocId
    ).toBeUndefined();
    expect(useTabsStore.getState().tabs.find(t => t.id === pTabId)?.viaParentDocId).toBe('p1');
  });

  it('uses accurate delete confirmation wording when subpages are protected by surviving links or unsaved tabs', async () => {
    const p = makeNbDoc('p', 'Parent', ['c1']);
    const c1 = makeNbDoc('c1', 'Protected Child');
    useCloudStore.setState({ documents: [p, c1] });

    // Unsaved new notebook tab holds a pageLink to c1.
    const draftTabId = useTabsStore
      .getState()
      .openExtensionTab('notebook', {}, { title: 'Draft Linker' });
    useNotebookStore.getState().createNotebook(draftTabId, 'Draft Linker');
    useNotebookStore.getState().setNotebookDoc(draftTabId, {
      type: 'doc',
      content: [{ type: 'pageLink', attrs: { pageId: 'c1', title: 'Protected Child' } }]
    });

    const confirmSpy = vi
      .spyOn(useDialogStore.getState(), 'confirm')
      .mockImplementationOnce(async opts => {
        expect(typeof opts).toBe('object');
        if (typeof opts === 'object') {
          expect(opts.checkbox).toBeUndefined();
          expect(opts.message).toContain('It has 1 subpage.');
          expect(opts.message).toContain('1 subpage is linked or referenced by another notebook');
          expect(opts.message).toContain('will be kept');
        }
        return true;
      });

    const deleted = await confirmAndDeleteNotebook('p', 'Parent');
    expect(deleted).toBe(true);
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(deleteDocApiMock).toHaveBeenCalledWith('p');
    expect(deleteDocApiMock).not.toHaveBeenCalledWith('c1');
  });

  it('states total subpage count, kept count, and checkbox count consistently across singular/plural cases', async () => {
    const cases = [
      {
        deletable: ['c1'],
        kept: ['k1'],
        expectedTotal: '2 subpages',
        expectedKept: '1 subpage is',
        expectedCheckbox: 'Also delete 1 subpage'
      },
      {
        deletable: ['c1'],
        kept: ['k1', 'k2'],
        expectedTotal: '3 subpages',
        expectedKept: '2 subpages are',
        expectedCheckbox: 'Also delete 1 subpage'
      },
      {
        deletable: ['c1', 'c2', 'c3'],
        kept: ['k1'],
        expectedTotal: '4 subpages',
        expectedKept: '1 subpage is',
        expectedCheckbox: 'Also delete 3 subpages'
      },
      {
        deletable: [],
        kept: ['k1', 'k2'],
        expectedTotal: '2 subpages',
        expectedKept: '2 subpages are',
        expectedCheckbox: undefined
      }
    ];

    for (const c of cases) {
      deleteDocApiMock.mockClear();
      const allChildren = [...c.deletable, ...c.kept];
      const p = makeNbDoc('p', 'Parent', allChildren);
      const childDocs = allChildren.map(id => makeNbDoc(id, id));
      const survivor = makeNbDoc('survivor', 'Survivor', c.kept);
      useCloudStore.setState({ documents: [p, ...childDocs, survivor] });

      const confirmSpy = vi
        .spyOn(useDialogStore.getState(), 'confirm')
        .mockResolvedValueOnce(false);

      await confirmAndDeleteNotebook('p', 'Parent');
      const opts = confirmSpy.mock.calls[0]?.[0];
      expect(typeof opts).toBe('object');
      if (typeof opts === 'object') {
        expect(opts.message).toContain(`It has ${c.expectedTotal}.`);
        expect(opts.message).toContain(
          `${c.expectedKept} linked or referenced by another notebook and will be kept.`
        );
        expect(opts.checkbox?.label).toBe(c.expectedCheckbox);
      }
      confirmSpy.mockRestore();
    }
  });

  it('re-analyzes after confirmation, spares newly linked or unconfirmed subpages, handles mid-loop links, and notifies user (LREV-1 & LUAT-2)', async () => {
    const p = makeNbDoc('p', 'Parent', ['c1', 'c2']);
    const c1 = makeNbDoc('c1', 'Child 1');
    const c2 = makeNbDoc('c2', 'Child 2');
    const c3 = makeNbDoc('c3', 'Late Unconfirmed Child');
    const s = makeNbDoc('s', 'Survivor');
    useCloudStore.setState({ documents: [p, c1, c2, s] });

    const alertSpy = vi.spyOn(useDialogStore.getState(), 'alert').mockResolvedValue(undefined);
    vi.spyOn(useDialogStore.getState(), 'confirm').mockImplementationOnce(async opts => {
      // While the dialog is open, sync delivers a link from s -> c1 and adds unconfirmed c3 to p.
      const sWithLink: CloudDocument = {
        ...s,
        content: JSON.stringify({
          version: 2,
          title: 'Survivor',
          doc: {
            type: 'doc',
            content: [{ type: 'pageLink', attrs: { pageId: 'c1', title: 'Child 1' } }]
          },
          createdAt: s.createdAt,
          updatedAt: s.updatedAt
        })
      };
      const pWithC3 = makeNbDoc('p', 'Parent', ['c1', 'c2', 'c3']);
      useCloudStore.setState({ documents: [pWithC3, c1, c2, c3, sWithLink] });
      if (typeof opts === 'object') opts.checkbox?.onConfirm(true);
      return true;
    });

    // Also simulate a link to c2 arriving mid-loop during deleteCloudDocument('p').
    deleteDocApiMock.mockImplementationOnce(async () => {
      useCloudStore.setState(prev => ({
        documents: prev.documents.map(d =>
          d.id === 's'
            ? {
                ...d,
                content: JSON.stringify({
                  version: 2,
                  title: 'Survivor',
                  doc: {
                    type: 'doc',
                    content: [
                      { type: 'pageLink', attrs: { pageId: 'c1', title: 'Child 1' } },
                      { type: 'pageLink', attrs: { pageId: 'c2', title: 'Child 2' } }
                    ]
                  },
                  createdAt: d.createdAt,
                  updatedAt: d.updatedAt
                })
              }
            : d
        )
      }));
      return { success: true };
    });

    const deleted = await confirmAndDeleteNotebook('p', 'Parent');
    expect(deleted).toBe(true);
    // Only p was deleted; c1 (post-confirm link), c2 (mid-loop link), and c3 (unconfirmed) were kept.
    expect(deleteDocApiMock).toHaveBeenCalledTimes(1);
    expect(deleteDocApiMock).toHaveBeenCalledWith('p');
    expect(useCloudStore.getState().documents.map(d => d.id)).toEqual(['c1', 'c2', 'c3', 's']);
    expect(alertSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Subpages Kept',
        message: expect.stringContaining('2 subpages')
      })
    );
  });

  it('navigates in same tab on plain click, supports Back/Forward flushing edits, and opens new tab on newTab: true', async () => {
    const parentDoc = makeNbDoc('p1', 'Parent', ['c1']);
    const childDoc = makeNbDoc('c1', 'Child', ['g1']);
    const grandDoc = makeNbDoc('g1', 'Grandchild');
    useCloudStore.setState({ documents: [parentDoc, childDoc, grandDoc], hasLoaded: true });

    const tabId = useTabsStore
      .getState()
      .openCloudDocumentTab(parentDoc.id, parentDoc.name, 'notebook', parentDoc.content);
    useNotebookStore
      .getState()
      .loadNotebook(
        tabId,
        JSON.parse(parentDoc.content) as ReturnType<typeof createEmptyNotebookV2>
      );

    // Plain click p1 -> c1 stays in same tab and records history.
    expect(await openLinkedPageFromTab(tabId, 'c1')).toBe(true);
    expect(useTabsStore.getState().tabs).toHaveLength(1);
    const tabAfterC1 = useTabsStore.getState().tabs[0]!;
    expect(tabAfterC1.id).toBe(tabId);
    expect(tabAfterC1.cloudDocumentId).toBe('c1');
    expect(tabAfterC1.extension?.payload).toEqual({ docId: 'c1' });
    expect(tabAfterC1.viaParentDocId).toBe('p1');
    expect(useNotebookStore.getState().getDocument(tabId)?.title).toBe('Child');
    expect(useNotebookStore.getState().navEpochs[tabId]).toBe(1);

    // Edit c1 before navigating to g1 -> flush writes c1 before switching.
    useNotebookStore.getState().setNotebookDoc(tabId, {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Edited child' }] }]
    });
    updateDocApiMock.mockResolvedValueOnce({
      ...childDoc,
      content: serializeNotebookV2(useNotebookStore.getState().notebooks[tabId]!),
      updatedAt: '2026-11-27T00:05:00.000Z'
    });

    expect(await openLinkedPageFromTab(tabId, 'g1')).toBe(true);
    expect(updateDocApiMock).toHaveBeenCalledTimes(1);
    expect(useTabsStore.getState().tabs[0]?.cloudDocumentId).toBe('g1');
    expect(useNotebookStore.getState().navHistory[tabId]).toEqual({
      entries: [
        { docId: 'p1', viaParentDocId: undefined },
        { docId: 'c1', viaParentDocId: 'p1' },
        { docId: 'g1', viaParentDocId: 'c1' }
      ],
      index: 2
    });

    // Ctrl+click (newTab: true) from g1 -> p1 opens a second tab and leaves g1's tab & history intact.
    expect(await openLinkedPageFromTab(tabId, 'p1', { newTab: true })).toBe(true);
    expect(useTabsStore.getState().tabs).toHaveLength(2);
    const newTab = useTabsStore.getState().tabs.find(t => t.id !== tabId)!;
    expect(newTab.cloudDocumentId).toBe('p1');
    expect(useTabsStore.getState().activeTabId).toBe(newTab.id);

    // Switch back to tabId and close newTab so Back can walk g1 -> c1 -> p1 in-place.
    useTabsStore.getState().setActiveTab(tabId);
    useTabsStore.setState(s => ({ tabs: s.tabs.filter(t => t.id === tabId) }));

    expect(await navigateNotebookHistory(tabId, 'back')).toBe(true);
    expect(useTabsStore.getState().tabs[0]?.cloudDocumentId).toBe('c1');
    expect(useTabsStore.getState().tabs[0]?.viaParentDocId).toBe('p1');
    expect(useNotebookStore.getState().navHistory[tabId]?.index).toBe(1);

    expect(await navigateNotebookHistory(tabId, 'back')).toBe(true);
    expect(useTabsStore.getState().tabs[0]?.cloudDocumentId).toBe('p1');
    expect(useTabsStore.getState().tabs[0]?.viaParentDocId).toBeUndefined();
    expect(useNotebookStore.getState().navHistory[tabId]?.index).toBe(0);

    // Back at index 0 returns false.
    expect(await navigateNotebookHistory(tabId, 'back')).toBe(false);

    // Forward skips c1 if c1 was deleted from cloudStore.
    useCloudStore.setState({ documents: [parentDoc, grandDoc], hasLoaded: true });
    expect(await navigateNotebookHistory(tabId, 'forward')).toBe(true);
    expect(useTabsStore.getState().tabs[0]?.cloudDocumentId).toBe('g1');
    expect(useNotebookStore.getState().navHistory[tabId]?.index).toBe(2);
  });

  it('aborts in-tab navigation when flush fails on dirty tab and keeps unsaved edits intact', async () => {
    const parentDoc = makeNbDoc('p1', 'Parent', ['c1']);
    const childDoc = makeNbDoc('c1', 'Child');
    useCloudStore.setState({ documents: [parentDoc, childDoc], hasLoaded: true });

    const tabId = useTabsStore
      .getState()
      .openCloudDocumentTab(parentDoc.id, parentDoc.name, 'notebook', parentDoc.content);
    useNotebookStore
      .getState()
      .loadNotebook(
        tabId,
        JSON.parse(parentDoc.content) as ReturnType<typeof createEmptyNotebookV2>
      );
    useNotebookStore.getState().setNotebookDoc(tabId, {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Unsaved critical edit' }] }]
    });

    updateDocApiMock.mockRejectedValueOnce(new Error('Disk/network error'));
    const ok = await openLinkedPageFromTab(tabId, 'c1');
    expect(ok).toBe(false);
    expect(useTabsStore.getState().tabs.find(t => t.id === tabId)?.cloudDocumentId).toBe('p1');
    expect(useNotebookStore.getState().saveErrors[tabId]).toContain('Disk/network error');
    expect(JSON.stringify(useNotebookStore.getState().getDocument(tabId)?.doc)).toContain(
      'Unsaved critical edit'
    );
  });

  it('saves an unsaved new notebook before navigating via a pageLink so Back returns to it', async () => {
    const targetDoc = makeNbDoc('target-1', 'Target Note');
    useCloudStore.setState({ documents: [targetDoc], hasLoaded: true });

    const tabId = useTabsStore.getState().openExtensionTab('notebook', {}, { title: 'Draft' });
    useNotebookStore.getState().createNotebook(tabId, 'Draft');
    useNotebookStore.getState().setNotebookDoc(tabId, {
      type: 'doc',
      content: [{ type: 'pageLink', attrs: { pageId: 'target-1', title: 'Target Note' } }]
    });

    createDocApiMock.mockImplementationOnce(
      async (name: string, type: string, content: string) => ({
        id: 'saved-draft-1',
        userId: 'u1',
        name,
        type,
        content,
        createdAt: '2026-11-27T00:00:00.000Z',
        updatedAt: '2026-11-27T00:00:00.000Z'
      })
    );

    expect(await openLinkedPageFromTab(tabId, 'target-1', { recordViaParent: false })).toBe(true);
    expect(useTabsStore.getState().tabs.find(t => t.id === tabId)?.cloudDocumentId).toBe(
      'target-1'
    );
    expect(useNotebookStore.getState().navHistory[tabId]).toEqual({
      entries: [
        { docId: 'saved-draft-1', viaParentDocId: undefined },
        { docId: 'target-1', viaParentDocId: undefined }
      ],
      index: 1
    });

    expect(await navigateNotebookHistory(tabId, 'back')).toBe(true);
    expect(useTabsStore.getState().tabs.find(t => t.id === tabId)?.cloudDocumentId).toBe(
      'saved-draft-1'
    );
  });

  it('opens a new tab instead of overwriting a .dnb file tab', async () => {
    const targetDoc = makeNbDoc('cloud-target', 'Cloud Target');
    useCloudStore.setState({ documents: [targetDoc], hasLoaded: true });

    const fileTabId = useTabsStore
      .getState()
      .openExtensionTab(
        'notebook',
        { filePath: '/tmp/note.dnb' },
        { title: 'Local File', filePath: '/tmp/note.dnb' }
      );
    useNotebookStore.getState().loadNotebook(fileTabId, createEmptyNotebookV2('Local File'));

    expect(await openLinkedPageFromTab(fileTabId, 'cloud-target', { recordViaParent: false })).toBe(
      true
    );
    expect(useTabsStore.getState().tabs).toHaveLength(2);
    expect(useTabsStore.getState().tabs.find(t => t.id === fileTabId)?.filePath).toBe(
      '/tmp/note.dnb'
    );
  });
});
