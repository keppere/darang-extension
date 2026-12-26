// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudDocument } from '@shared/types/document.types';

const { updateDocument, createDocument, deleteDocument } = vi.hoisted(() => ({
  updateDocument: vi.fn(),
  createDocument: vi.fn(),
  deleteDocument: vi.fn()
}));
vi.mock('@renderer/bridge/api', () => ({
  api: {
    sync: { updateDocument, createDocument, deleteDocument, loadTabs: () => Promise.resolve(null) }
  },
  invoke: (answer: unknown) => Promise.resolve(answer)
}));

import {
  flushAllDocuments,
  resetDocuments,
  setStoredDocuments,
  setSwitchingWorkspace,
  unsavedTabIds
} from '@host/renderer/testing/documents';
import {
  deleteHostCloudDocument,
  getCloudSyncState,
  getHostTabs
} from '@host/renderer/cloudDocuments';
import { closeTabs, openTab } from '@host/renderer/tabs';
import { registerTabKind } from '@host/renderer/tabKinds';
import {
  emptyCollection,
  parseCollection,
  serializeCollection
} from '@ext/http/shared/collectionDocument';
import {
  addFolder,
  addRequest,
  editRequest,
  findRequest,
  renameItem
} from '@ext/http/shared/collectionEdits';
import { AUTOSAVE_DEBOUNCE_MS, AUTOSAVE_MAX_WAIT_MS } from './collectionAutosave';
import { editCollection, getOpenCollection, useCollectionsStore } from './collections.store';
import { openRequestTab, REQUEST_TAB, showInCollection } from './collectionTabs';
import { getCollectionView, setExpanded } from './collectionViews.store';
import { isScratchWorthKeeping, openScratch } from '../request/scratch';
import { useCollectionSync } from './useCollectionSync';

for (const id of ['http-collection', REQUEST_TAB] as const) {
  registerTabKind({
    id,
    title: id,
    component: vi.fn() as never,
    icon: () => null,
    persisted: true
  });
}

const ID = 'doc-1';
const START = serializeCollection(
  addRequest(addRequest(emptyCollection(), { id: 'r1', name: 'One' }), { id: 'r2', name: 'Two' })
);

let clock = 0;
const documentOf = (content: string, name = 'API'): CloudDocument => ({
  id: ID,
  userId: 'u',
  name,
  type: 'http-collection',
  content,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: new Date(Date.UTC(2026, 0, 2) + ++clock * 1000).toISOString()
});

const withUrl = (content: string, requestId: string, url: string): string => {
  const parsed = parseCollection(content);
  if (!parsed.ok) throw new Error(parsed.reason);
  return serializeCollection(
    editRequest(parsed.collection, requestId, request => ({ ...request, url }))
  );
};
const editUrl = (requestId: string, url: string) =>
  editCollection(ID, c => editRequest(c, requestId, request => ({ ...request, url })));
const url = (requestId: string) => {
  const entry = getOpenCollection(ID);
  return entry && findRequest(entry.collection, requestId)?.request.url;
};
const setDocuments = (...documents: CloudDocument[]) => act(() => setStoredDocuments(documents));
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const problem = () => useCollectionsStore.getState().problems[ID];

function Probe() {
  useCollectionSync(true);
  return null;
}

/** Opens the collection's tab, the way the app mounts it in development: twice. */
function open(content = START): void {
  setStoredDocuments([documentOf(content)]);
  openTab('http-collection', { docId: ID }, { title: 'API' });
  render(
    <StrictMode>
      <Probe />
    </StrictMode>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  updateDocument.mockReset();
  createDocument.mockReset();
  deleteDocument.mockReset();
  createDocument.mockImplementation((name: string, _type: string, content: string) =>
    documentOf(content, name)
  );
  updateDocument.mockImplementation((_id: string, _name: unknown, content: string) =>
    documentOf(content)
  );
  useCollectionsStore.setState({ open: {}, problems: {} });
  resetDocuments();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('saving', () => {
  it('saves once after a pause, says what it was based on, and does not send the name', async () => {
    open();
    act(() => editUrl('r1', '/a'));
    await pass(AUTOSAVE_DEBOUNCE_MS / 2);
    act(() => editUrl('r1', '/ab'));
    await pass(AUTOSAVE_DEBOUNCE_MS);
    expect(updateDocument).toHaveBeenCalledTimes(1);
    const [id, name, content, , , base] = updateDocument.mock.calls[0];
    expect([id, name, content, base]).toEqual([ID, undefined, withUrl(START, 'r1', '/ab'), START]);
    await pass(AUTOSAVE_MAX_WAIT_MS * 2);
    expect(updateDocument).toHaveBeenCalledTimes(1);
  });

  it('does not wait for ever while edits keep coming', async () => {
    open();
    for (let waited = 0; waited <= AUTOSAVE_MAX_WAIT_MS; waited += AUTOSAVE_DEBOUNCE_MS / 2) {
      act(() => editUrl('r1', `/${waited}`));
      await pass(AUTOSAVE_DEBOUNCE_MS / 2);
    }
    expect(updateDocument).toHaveBeenCalled();
  });

  it('shows what the save was merged with', async () => {
    open();
    const merged = withUrl(withUrl(START, 'r1', '/mine'), 'r2', '/theirs');
    updateDocument.mockImplementationOnce(() => documentOf(merged));
    act(() => editUrl('r1', '/mine'));
    await pass(AUTOSAVE_DEBOUNCE_MS);
    expect([url('r1'), url('r2')]).toEqual(['/mine', '/theirs']);
    await pass(AUTOSAVE_MAX_WAIT_MS);
    expect(updateDocument).toHaveBeenCalledTimes(1);
  });

  it('keeps an edit made during a merged save, and bases its save on the text it was made on', async () => {
    open();
    const answer = Promise.withResolvers<CloudDocument>();
    updateDocument.mockImplementationOnce(() => answer.promise);
    act(() => editUrl('r1', '/first'));
    await pass(AUTOSAVE_DEBOUNCE_MS);
    act(() => editUrl('r1', '/second'));
    const sent = withUrl(START, 'r1', '/first');
    await act(async () => answer.resolve(documentOf(withUrl(sent, 'r2', '/theirs'))));
    expect(url('r1')).toBe('/second');
    await pass(AUTOSAVE_DEBOUNCE_MS);
    const [, , content, , , base] = updateDocument.mock.calls[1];
    expect(content).toBe(withUrl(START, 'r1', '/second'));
    expect(base).toBe(sent);
  });

  it('keeps the edits and says so when a save fails, and flushes them later', async () => {
    open();
    updateDocument.mockImplementationOnce(() => Promise.reject(new Error('disk full')));
    act(() => editUrl('r1', '/a'));
    await pass(AUTOSAVE_DEBOUNCE_MS);
    expect(getOpenCollection(ID)?.saveError).toBe('disk full');
    expect(unsavedTabIds()).toHaveLength(1);
    await act(() => flushAllDocuments());
    expect(updateDocument).toHaveBeenCalledTimes(2);
    expect(getOpenCollection(ID)?.saveError).toBeUndefined();
    expect(unsavedTabIds()).toHaveLength(0);
  });
});

describe('changes from elsewhere', () => {
  it('shows them when nothing is unsaved here', () => {
    open();
    setDocuments(documentOf(withUrl(START, 'r2', '/theirs')));
    expect(url('r2')).toBe('/theirs');
  });

  it('keeps unsaved edits on screen, and saves them against what they were made on', async () => {
    open();
    act(() => editUrl('r1', '/mine'));
    setDocuments(documentOf(withUrl(START, 'r2', '/theirs')));
    expect([url('r1'), url('r2')]).toEqual(['/mine', '']);
    await pass(AUTOSAVE_DEBOUNCE_MS);
    expect(updateDocument.mock.calls[0][5]).toBe(START);
  });

  it('does not go back to a version a save replaced, when a late list brings it', async () => {
    open();
    const before = getCloudSyncState().documents;
    act(() => editUrl('r1', '/a'));
    await pass(AUTOSAVE_DEBOUNCE_MS);
    setDocuments(...before);
    expect(url('r1')).toBe('/a');
  });

  it('says that a collection deleted elsewhere is gone', () => {
    open();
    setDocuments();
    expect(getOpenCollection(ID)).toBeUndefined();
    expect(problem()).toContain('not found');
  });

  it('puts one back that was deleted elsewhere while it was edited here', async () => {
    open();
    updateDocument.mockImplementation(() => Promise.reject(new Error('Document not found')));
    act(() => editUrl('r1', '/mine'));
    setDocuments();
    await pass(AUTOSAVE_DEBOUNCE_MS);
    expect(createDocument.mock.calls[0]).toEqual([
      'API',
      'http-collection',
      withUrl(START, 'r1', '/mine'),
      undefined,
      undefined,
      ID
    ]);
    expect(url('r1')).toBe('/mine');
  });

  it('shows one that came while an edit was typed, when the edit is undone', async () => {
    open();
    act(() => editUrl('r1', '/a'));
    setDocuments(documentOf(withUrl(START, 'r2', '/theirs')));
    act(() => editUrl('r1', ''));
    expect(url('r2')).toBe('');
    await pass(AUTOSAVE_DEBOUNCE_MS);
    expect(updateDocument).not.toHaveBeenCalled();
    expect(url('r2')).toBe('/theirs');
  });

  it('shows what a save was merged with, when the edit made meanwhile is undone', async () => {
    open();
    const answer = Promise.withResolvers<CloudDocument>();
    updateDocument.mockImplementationOnce(() => answer.promise);
    act(() => editUrl('r1', '/first'));
    await pass(AUTOSAVE_DEBOUNCE_MS);
    act(() => editUrl('r1', '/second'));
    const sent = withUrl(START, 'r1', '/first');
    await act(async () => answer.resolve(documentOf(withUrl(sent, 'r2', '/theirs'))));
    act(() => editUrl('r1', '/first'));
    await pass(AUTOSAVE_DEBOUNCE_MS);
    expect(updateDocument).toHaveBeenCalledTimes(1);
    expect([url('r1'), url('r2')]).toEqual(['/first', '/theirs']);
  });
});

describe('two versions with one timestamp', () => {
  const AT = '2026-02-01T00:00:00.000Z';
  const at = (content: string, name?: string) => ({ ...documentOf(content, name), updatedAt: AT });
  const first = withUrl(START, 'r1', '/first');
  const second = withUrl(START, 'r1', '/second');

  /** Two saves, stored within one tick of the clock. */
  async function saveTwice(): Promise<void> {
    open();
    updateDocument.mockImplementation((_id: string, _name: unknown, content: string) =>
      at(content)
    );
    act(() => editUrl('r1', '/first'));
    await pass(AUTOSAVE_DEBOUNCE_MS);
    act(() => editUrl('r1', '/second'));
    await pass(AUTOSAVE_DEBOUNCE_MS);
  }

  it('shows another device’s text and a new name stored at that time', async () => {
    await saveTwice();
    setDocuments(at(second, 'Renamed'));
    expect(getOpenCollection(ID)?.name).toBe('Renamed');
    setDocuments(at(withUrl(second, 'r2', '/theirs')));
    expect(url('r2')).toBe('/theirs');
  });

  it('does not go back to the first of the two, when a late list brings it', async () => {
    await saveTwice();
    setDocuments(at(first));
    expect(url('r1')).toBe('/second');
  });
});

describe('while the workspace is switched', () => {
  const setBusy = (isBusy: boolean) => act(() => setSwitchingWorkspace(isBusy));

  it('waits, and then shows what was opened and what came meanwhile', () => {
    setSwitchingWorkspace(true);
    open();
    expect(getOpenCollection(ID)).toBeUndefined();
    setBusy(false);
    expect(url('r2')).toBe('');
    setBusy(true);
    setDocuments(documentOf(withUrl(START, 'r2', '/theirs')));
    expect(url('r2')).toBe('');
    setBusy(false);
    expect(url('r2')).toBe('/theirs');
  });

  it('takes a save that ends meanwhile, merged edits included', async () => {
    open();
    const answer = Promise.withResolvers<CloudDocument>();
    updateDocument.mockImplementationOnce(() => answer.promise);
    act(() => editUrl('r1', '/mine'));
    await pass(AUTOSAVE_DEBOUNCE_MS);
    setBusy(true);
    const merged = withUrl(withUrl(START, 'r1', '/mine'), 'r2', '/theirs');
    await act(async () => answer.resolve(documentOf(merged)));
    setBusy(false);
    expect([url('r1'), url('r2')]).toEqual(['/mine', '/theirs']);
    expect(getCloudSyncState().documents[0].content).toBe(merged);
    await pass(AUTOSAVE_MAX_WAIT_MS);
    expect(updateDocument).toHaveBeenCalledTimes(1);
  });

  it('puts an edited one back afterwards that was deleted elsewhere', async () => {
    open();
    updateDocument.mockImplementation(() => Promise.reject(new Error('Document not found')));
    act(() => editUrl('r1', '/mine'));
    setBusy(true);
    setDocuments();
    await pass(AUTOSAVE_DEBOUNCE_MS);
    expect(createDocument).not.toHaveBeenCalled();
    setBusy(false);
    await pass(AUTOSAVE_DEBOUNCE_MS);
    expect(createDocument).toHaveBeenCalledTimes(1);
    expect(url('r1')).toBe('/mine');
  });
});

describe('deleting it here', () => {
  const listed = () => getCloudSyncState().documents.map(({ id }) => id);

  it('does not put it back for unsaved edits, and closes the tabs of its requests', async () => {
    open();
    act(() => openRequestTab(ID, 'r1'));
    act(() => editUrl('r1', '/mine'));
    await act(() => deleteHostCloudDocument(ID));
    await pass(AUTOSAVE_MAX_WAIT_MS);
    expect(updateDocument).not.toHaveBeenCalled();
    expect(createDocument).not.toHaveBeenCalled();
    expect(getHostTabs().map(tab => tab.extension?.kind)).not.toContain(REQUEST_TAB);
  });

  it.each(['stored', 'refused'])(
    'does not bring it back when a save under way is %s after the delete',
    async outcome => {
      open();
      act(() => openRequestTab(ID, 'r1'));
      const answer = Promise.withResolvers<CloudDocument>();
      updateDocument.mockImplementationOnce(() => answer.promise);
      act(() => editUrl('r1', '/mine'));
      await pass(AUTOSAVE_DEBOUNCE_MS);
      await act(() => deleteHostCloudDocument(ID));
      await act(async () => {
        if (outcome === 'stored') answer.resolve(documentOf(withUrl(START, 'r1', '/mine')));
        else answer.reject(new Error('Document not found'));
      });
      await pass(AUTOSAVE_MAX_WAIT_MS);
      expect(listed()).toEqual([]);
      expect(getOpenCollection(ID)).toBeUndefined();
      expect(createDocument).not.toHaveBeenCalled();
    }
  );

  it('does not bring it back when a save starts and ends while the delete is under way', async () => {
    open();
    const deletion = Promise.withResolvers<void>();
    deleteDocument.mockImplementationOnce(() => deletion.promise);
    act(() => editUrl('r1', '/mine'));
    const deleting = deleteHostCloudDocument(ID);
    await pass(AUTOSAVE_DEBOUNCE_MS);
    await act(async () => {
      deletion.resolve();
      await deleting;
    });
    await pass(AUTOSAVE_MAX_WAIT_MS);
    expect(listed()).toEqual([]);
    expect(getOpenCollection(ID)).toBeUndefined();
  });

  it('forgets a delete that failed: an edit still wins over a later delete elsewhere', async () => {
    open();
    deleteDocument.mockImplementationOnce(() => Promise.reject(new Error('locked')));
    await act(async () => {
      await expect(deleteHostCloudDocument(ID)).rejects.toThrow('locked');
    });
    updateDocument.mockImplementation(() => Promise.reject(new Error('Document not found')));
    act(() => editUrl('r1', '/mine'));
    setDocuments();
    await pass(AUTOSAVE_DEBOUNCE_MS);
    expect(createDocument).toHaveBeenCalledTimes(1);
    expect(url('r1')).toBe('/mine');
  });
});

describe('what cannot be read', () => {
  it.each([
    ['{', 'damaged'],
    ['{"type":"other"}', 'does not hold a collection'],
    ['{"type":"http-collection","version":99,"items":[]}', 'later version']
  ])('is a problem and is never saved over: %s', async (content, text) => {
    open(content);
    expect(problem()).toContain(text);
    act(() => editUrl('r1', '/a'));
    await pass(AUTOSAVE_MAX_WAIT_MS);
    expect(updateDocument).not.toHaveBeenCalled();
    setDocuments(documentOf(START));
    expect(problem()).toBeUndefined();
    expect(url('r1')).toBe('');
  });
});

describe('the tabs of one collection', () => {
  it('names a request tab after its request, and opens each request once', () => {
    open();
    act(() => openRequestTab(ID, 'r1'));
    act(() => openRequestTab(ID, 'r1'));
    act(() => editCollection(ID, c => renameItem(c, 'r1', 'Renamed')));
    expect(getHostTabs().map(({ title }) => title)).toEqual(['API', 'Renamed']);
  });

  it('opens the folders a request is in, to show it in the collection', () => {
    let nested = addFolder(emptyCollection(), { id: 'f1', name: 'Outer' });
    nested = addFolder(nested, { id: 'f2', name: 'Inner', parentId: 'f1' });
    nested = addFolder(nested, { id: 'f3', name: 'Other' });
    open(serializeCollection(addRequest(nested, { id: 'r', name: 'Deep', parentId: 'f2' })));
    act(() => setExpanded(ID, ['f1', 'f2', 'f3'], false));
    act(() => showInCollection(ID, 'r'));
    expect(getCollectionView(ID)).toMatchObject({ selectedId: 'r', collapsedIds: ['f3'] });
  });

  it('keeps the collection while one of them is open, and lets go of it with the last', async () => {
    open();
    act(() => openRequestTab(ID, 'r1'));
    const [first, second] = getHostTabs();
    await act(async () => closeTabs([first.id]));
    expect(getOpenCollection(ID)).toBeDefined();
    await act(async () => closeTabs([second.id]));
    expect(getOpenCollection(ID)).toBeUndefined();
  });

  it('saves the edits before the tab closes', async () => {
    open();
    act(() => editUrl('r1', '/a'));
    const [tab] = getHostTabs();
    await act(async () => closeTabs([tab.id]));
    expect(updateDocument).toHaveBeenCalledTimes(1);
  });
});

describe('a request in no collection', () => {
  const scratchTab = () => {
    const tab = getHostTabs().find(({ extension }) => extension?.kind === REQUEST_TAB);
    if (tab?.extension?.kind !== REQUEST_TAB) throw new Error('no request tab');
    return tab.extension.payload;
  };
  const urlOf = ({ collectionId, requestId }: ReturnType<typeof scratchTab>) => {
    const entry = getOpenCollection(collectionId);
    return entry && findRequest(entry.collection, requestId)?.request.url;
  };

  it('is kept on this device, and comes back with its tab', async () => {
    open();
    act(() => openScratch({ request: { url: 'https://a.test' }, environmentId: 'e1' }));
    const ref = scratchTab();
    expect(getCollectionView(ref.collectionId).environmentId).toBe('e1');
    act(() =>
      editCollection(ref.collectionId, c =>
        editRequest(c, ref.requestId, request => ({ ...request, url: 'https://b.test' }))
      )
    );
    await pass(AUTOSAVE_DEBOUNCE_MS);
    expect(updateDocument).not.toHaveBeenCalled();
    expect(createDocument).not.toHaveBeenCalled();

    // As after a restart: the tab is there, the store is empty.
    cleanup();
    useCollectionsStore.setState({ open: {}, problems: {} });
    render(<Probe />);
    expect(urlOf(ref)).toBe('https://b.test');
    expect(isScratchWorthKeeping(ref.collectionId)).toBe(true);

    localStorage.clear();
    cleanup();
    useCollectionsStore.setState({ open: {}, problems: {} });
    render(<Probe />);
    expect(useCollectionsStore.getState().problems[ref.collectionId]).toContain('device');
  });

  it('says so when the device has no room for it', async () => {
    open();
    act(() => openScratch());
    const { collectionId, requestId } = scratchTab();
    expect(isScratchWorthKeeping(collectionId)).toBe(false);
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    act(() =>
      editCollection(collectionId, c =>
        editRequest(c, requestId, request => ({ ...request, url: 'x' }))
      )
    );
    await pass(AUTOSAVE_DEBOUNCE_MS);
    setItem.mockRestore();
    expect(getOpenCollection(collectionId)?.saveError).toBe('quota');
  });
});
