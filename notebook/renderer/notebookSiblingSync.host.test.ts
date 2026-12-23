// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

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

import { activateRendererExtensions } from '@host/renderer/lifecycle';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';
import {
  canonicalNotebookHash,
  createEmptyNotebookV2
} from '@ext/notebook/shared/notebookDocument';
import {
  findSiblingNotebookTabIds,
  markSiblingTabsSaved,
  mirrorDocToSiblingTabs,
  mirrorTitleToSiblingTabs
} from './notebookSiblingSync';

const { RENDERER_EXTENSIONS } = await import('@ext/registry/rendererPackaged');
const { useTabsStore } = await import('@renderer/store/tabs.store');
activateRendererExtensions(RENDERER_EXTENSIONS);

describe('notebookSiblingSync', () => {
  beforeEach(() => {
    useTabsStore.setState({ tabs: [], activeTabId: null });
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
  });

  it('mirrors body and title edits to sibling tabs on the same docId while skipping unrelated and load-error tabs', () => {
    const tabA = useTabsStore
      .getState()
      .openExtensionTab('notebook', { docId: 'doc-1' }, { title: 'Note' });
    const tabB = useTabsStore
      .getState()
      .openExtensionTab('notebook', { docId: 'doc-1' }, { title: 'Note' });
    const tabErr = useTabsStore
      .getState()
      .openExtensionTab('notebook', { docId: 'doc-1' }, { title: 'Note' });
    const tabOther = useTabsStore
      .getState()
      .openExtensionTab('notebook', { docId: 'doc-2' }, { title: 'Other' });
    useTabsStore.setState(s => ({
      tabs: s.tabs.map(t =>
        t.id === tabA || t.id === tabB || t.id === tabErr
          ? { ...t, cloudDocumentId: 'doc-1' }
          : { ...t, cloudDocumentId: 'doc-2' }
      )
    }));

    const baseDoc = createEmptyNotebookV2('Note');
    useNotebookStore.getState().loadNotebook(tabA, baseDoc);
    useNotebookStore.getState().loadNotebook(tabB, baseDoc);
    useNotebookStore.getState().setLoadError(tabErr, 'Failed');
    useNotebookStore.getState().loadNotebook(tabOther, createEmptyNotebookV2('Other'));

    expect(findSiblingNotebookTabIds(tabA, 'doc-1')).toEqual([tabB, tabErr]);

    const nextProse = {
      type: 'doc' as const,
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Synced body' }] }]
    };
    useNotebookStore.getState().setNotebookDoc(tabA, nextProse);
    mirrorDocToSiblingTabs(tabA, nextProse);

    expect(useNotebookStore.getState().getDocument(tabB)?.doc).toEqual(nextProse);
    expect(useNotebookStore.getState().getDocument(tabErr)).toBeUndefined();
    expect(useNotebookStore.getState().getDocument(tabOther)?.title).toBe('Other');

    useNotebookStore.getState().setNotebookTitle(tabA, 'Renamed Note');
    mirrorTitleToSiblingTabs(tabA, 'Renamed Note');

    expect(useNotebookStore.getState().getDocument(tabB)?.title).toBe('Renamed Note');
    expect(useTabsStore.getState().tabs.find(t => t.id === tabB)?.title).toBe('Renamed Note');
    expect(useTabsStore.getState().tabs.find(t => t.id === tabOther)?.title).toBe('Other');
  });

  it('marks matching sibling tabs clean and advances savedHash when sibling has newer edits', () => {
    const tabA = useTabsStore
      .getState()
      .openExtensionTab('notebook', { docId: 'doc-1' }, { title: 'Note' });
    const tabB = useTabsStore
      .getState()
      .openExtensionTab('notebook', { docId: 'doc-1' }, { title: 'Note' });
    useTabsStore.setState(s => ({
      tabs: s.tabs.map(t => ({ ...t, cloudDocumentId: 'doc-1' }))
    }));

    const baseDoc = createEmptyNotebookV2('Note');
    useNotebookStore.getState().loadNotebook(tabA, baseDoc);
    useNotebookStore.getState().loadNotebook(tabB, baseDoc);
    useNotebookStore.getState().setSaveError(tabB, 'previous err');

    const snapshotDoc = {
      ...baseDoc,
      doc: {
        type: 'doc' as const,
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Saved v1' }] }]
      }
    };
    const snapshotHash = canonicalNotebookHash(snapshotDoc);

    // Case 1: sibling matches saved snapshot -> becomes clean & clears saveError.
    useNotebookStore.getState().setNotebookDoc(tabB, snapshotDoc.doc);
    markSiblingTabsSaved(tabA, 'doc-1', snapshotHash);
    expect(useNotebookStore.getState().isDirty(tabB)).toBe(false);
    expect(useNotebookStore.getState().saveErrors[tabB]).toBeUndefined();

    // Case 2: sibling already has newer edits -> remains dirty with savedHash advanced to snapshotHash.
    useNotebookStore.getState().setNotebookDoc(tabB, {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Newer edit v2' }] }]
    });
    markSiblingTabsSaved(tabA, 'doc-1', snapshotHash);
    expect(useNotebookStore.getState().isDirty(tabB)).toBe(true);
    expect(useNotebookStore.getState().savedHashes[tabB]).toBe(snapshotHash);
  });
});
