// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmptyNotebookV2 } from '@ext/notebook/shared/notebookDocument';

const updateDocumentMock = vi.fn();
const createDocumentMock = vi.fn();
const saveFileMock = vi.fn();

vi.mock('@renderer/bridge/api', () => ({
  api: {
    sync: {
      loadTabs: vi.fn().mockResolvedValue({ success: true, data: null }),
      clearTempOutput: () => ({ kind: 'noop', args: [] }),
      updateDocument: (...args: unknown[]) => ({ kind: 'update', args }),
      createDocument: (...args: unknown[]) => ({ kind: 'create', args })
    }
  },
  invoke: (req: { kind: string; args: unknown[] }) => {
    if (req.kind === 'update') return updateDocumentMock(...req.args);
    if (req.kind === 'create') return createDocumentMock(...req.args);
    return Promise.resolve();
  }
}));

vi.mock('@ext/notebook/renderer/notebookFileApi', () => ({
  notebookFileApi: {
    save: (...args: unknown[]) => saveFileMock(...args)
  }
}));

const { activateRendererExtensions } = await import('@host/renderer/lifecycle');
const { RENDERER_EXTENSIONS } = await import('@ext/registry/rendererPackaged');
const {
  NOTEBOOK_AUTOSAVE_DEBOUNCE_MS,
  NOTEBOOK_AUTOSAVE_MAX_WAIT_MS,
  scheduleNotebookAutosave,
  flushNotebookAutosave,
  flushAllNotebookAutosaves,
  cancelNotebookAutosave,
  hasPendingNotebookAutosave,
  isNotebookAutosaveSuppressed,
  suppressNotebookAutosave
} = await import('./notebookAutosave');
const { flushAllDocuments, getPendingTabsToFlush, releaseDocumentTabs } =
  await import('@renderer/utils/documentFlusher');
const { useNotebookStore } = await import('@ext/notebook/renderer/notebook.store');
const { useTabsStore } = await import('@renderer/store/tabs.store');
const { useCloudStore } = await import('@renderer/store/cloud.store');

type EditorTab = ReturnType<typeof useTabsStore.getState>['tabs'][number];
activateRendererExtensions(RENDERER_EXTENSIONS);

const makeTab = (over: Partial<EditorTab> & { id: string }): EditorTab =>
  ({
    title: 'Note',
    extension: {
      kind: 'notebook',
      payload: {
        ...(over.cloudDocumentId ? { docId: over.cloudDocumentId } : {}),
        ...(over.filePath ? { filePath: over.filePath } : {})
      }
    },
    sql: '',
    connectionId: '',
    isRunning: false,
    isDirty: false,
    isDashboardTab: false,
    pendingEdits: [],
    pendingDeletes: [],
    pendingInserts: [],
    parameterValues: {},
    ...over
  }) as EditorTab;

function seedCloudTab(tabId = 'tab-1', cloudDocumentId = 'doc-1', title = 'My Note') {
  const initialDoc = createEmptyNotebookV2(title, '2026-01-01T00:00:00.000Z');
  useTabsStore.setState(s => ({
    tabs: [...s.tabs.filter(t => t.id !== tabId), makeTab({ id: tabId, cloudDocumentId, title })],
    activeTabId: tabId
  }));
  useNotebookStore.getState().loadNotebook(tabId, initialDoc);
  useCloudStore.setState(s => ({
    documents: [
      ...s.documents.filter(d => d.id !== cloudDocumentId),
      {
        id: cloudDocumentId,
        userId: 'u1',
        name: title,
        type: 'notebook',
        content: JSON.stringify(initialDoc),
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z'
      }
    ],
    hasLoaded: true
  }));
}

function editNotebook(tabId: string, text: string) {
  useNotebookStore.getState().setNotebookDoc(tabId, {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }]
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  useNotebookStore.setState({ notebooks: {}, savedHashes: {}, loadErrors: {}, editorStates: {} });
  useTabsStore.setState({ tabs: [], activeTabId: null });
  useCloudStore.setState({ documents: [], hasLoaded: false, error: null });
  updateDocumentMock.mockImplementation(async (id: string, name?: string, content = '') => ({
    id,
    userId: 'u1',
    name: name ?? useCloudStore.getState().documents.find(d => d.id === id)?.name ?? 'Note',
    type: 'notebook',
    content,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-11-26T10:00:00.000Z'
  }));
  createDocumentMock.mockImplementation(async (name: string, type: string, content: string) => ({
    id: 'new-doc-id',
    userId: 'u1',
    name,
    type,
    content,
    createdAt: '2026-11-26T10:00:00.000Z',
    updatedAt: '2026-11-26T10:00:00.000Z'
  }));
  saveFileMock.mockResolvedValue(undefined);
});

afterEach(() => {
  cancelNotebookAutosave('tab-1');
  cancelNotebookAutosave('tab-2');
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('notebookAutosave', () => {
  it('debounces rapid edits (800ms) and writes only once after typing pauses', async () => {
    seedCloudTab('tab-1', 'doc-1');
    editNotebook('tab-1', 'edit 1');
    scheduleNotebookAutosave('tab-1');
    expect(hasPendingNotebookAutosave('tab-1')).toBe(true);

    await vi.advanceTimersByTimeAsync(NOTEBOOK_AUTOSAVE_DEBOUNCE_MS - 100);
    expect(updateDocumentMock).not.toHaveBeenCalled();

    editNotebook('tab-1', 'edit 2');
    scheduleNotebookAutosave('tab-1');
    await vi.advanceTimersByTimeAsync(NOTEBOOK_AUTOSAVE_DEBOUNCE_MS - 100);
    expect(updateDocumentMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(100);
    expect(updateDocumentMock).toHaveBeenCalledTimes(1);
    expect(useNotebookStore.getState().isDirty('tab-1')).toBe(false);
    expect(hasPendingNotebookAutosave('tab-1')).toBe(false);
  });

  it('forces an intermediate flush at 5000ms maxWait during continuous typing', async () => {
    seedCloudTab('tab-1', 'doc-1');

    // Edit every 400ms so trailing 800ms debounce keeps resetting until 5000ms maxWait fires.
    const steps = NOTEBOOK_AUTOSAVE_MAX_WAIT_MS / 400;
    for (let i = 0; i < steps; i++) {
      editNotebook('tab-1', `keystroke ${i}`);
      scheduleNotebookAutosave('tab-1');
      await vi.advanceTimersByTimeAsync(400);
    }

    expect(updateDocumentMock).toHaveBeenCalledTimes(1);
  });

  it('promotes a brand-new unbound dirty notebook via createDocument and binds cloudDocumentId once', async () => {
    useTabsStore.setState({ tabs: [makeTab({ id: 'tab-new', title: 'Scratch Note' })] });
    useNotebookStore.getState().createNotebook('tab-new', 'Scratch Note');
    editNotebook('tab-new', 'first draft');

    await flushNotebookAutosave('tab-new');

    expect(createDocumentMock).toHaveBeenCalledTimes(1);
    expect(updateDocumentMock).not.toHaveBeenCalled();
    expect(useTabsStore.getState().tabs[0].cloudDocumentId).toBe('new-doc-id');
    expect(useNotebookStore.getState().isDirty('tab-new')).toBe(false);

    // Subsequent edit updates the bound cloud document instead of calling createDocument again
    editNotebook('tab-new', 'second draft');
    await flushNotebookAutosave('tab-new');
    expect(createDocumentMock).toHaveBeenCalledTimes(1);
    expect(updateDocumentMock).toHaveBeenCalledWith(
      'new-doc-id',
      undefined,
      expect.stringContaining('second draft'),
      undefined,
      undefined,
      expect.stringContaining('first draft')
    );
  });

  it('writes file-backed notebooks via notebookApi.save without cloud IPC', async () => {
    const doc = createEmptyNotebookV2('File Note', '2026-01-01T00:00:00.000Z');
    useTabsStore.setState({ tabs: [makeTab({ id: 'tab-file', filePath: '/tmp/work.dnb' })] });
    useNotebookStore.getState().loadNotebook('tab-file', doc);
    editNotebook('tab-file', 'saved to file');

    await flushNotebookAutosave('tab-file');

    expect(saveFileMock).toHaveBeenCalledWith(
      '/tmp/work.dnb',
      expect.stringContaining('saved to file')
    );
    expect(updateDocumentMock).not.toHaveBeenCalled();
    expect(useNotebookStore.getState().isDirty('tab-file')).toBe(false);
  });

  it('never writes a notebook with a loadError, and flush rejects if IPC/disk write fails', async () => {
    useTabsStore.setState({ tabs: [makeTab({ id: 'tab-err', cloudDocumentId: 'doc-e' })] });
    useNotebookStore.getState().setLoadError('tab-err', 'Unsupported version 3');
    scheduleNotebookAutosave('tab-err');
    await flushNotebookAutosave('tab-err');
    expect(updateDocumentMock).not.toHaveBeenCalled();

    seedCloudTab('tab-1', 'doc-1');
    editNotebook('tab-1', 'precious edit');
    updateDocumentMock.mockRejectedValueOnce(new Error('SQLITE_FULL'));

    await expect(flushNotebookAutosave('tab-1')).rejects.toThrow('SQLITE_FULL');
    expect(useNotebookStore.getState().isDirty('tab-1')).toBe(true);
  });

  it('keeps concurrent mid-flight edits dirty and flushes the latest snapshot cleanly', async () => {
    seedCloudTab('tab-1', 'doc-1');
    editNotebook('tab-1', 'edit during push');

    let releaseFirstWrite!: (val: unknown) => void;
    updateDocumentMock.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          releaseFirstWrite = resolve;
        })
    );

    const firstFlush = flushNotebookAutosave('tab-1');

    // User types more while first IPC call is in flight
    editNotebook('tab-1', 'edit AFTER push started');
    scheduleNotebookAutosave('tab-1');

    releaseFirstWrite({
      id: 'doc-1',
      userId: 'u1',
      name: 'My Note',
      type: 'notebook',
      content: JSON.stringify(useNotebookStore.getState().notebooks['tab-1']),
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-11-26T10:00:01.000Z'
    });

    await firstFlush;

    expect(updateDocumentMock).toHaveBeenCalledTimes(2);
    expect(String(updateDocumentMock.mock.calls[0][2])).toContain('edit during push');
    expect(String(updateDocumentMock.mock.calls[1][2])).toContain('edit AFTER push started');
    expect(useNotebookStore.getState().isDirty('tab-1')).toBe(false);
  });

  it('suppresses autosave scheduling while suppressNotebookAutosave is active and supports flushAllNotebookAutosaves', async () => {
    seedCloudTab('tab-1', 'doc-1');
    seedCloudTab('tab-2', 'doc-2', 'Note 2');

    let insideSuppression = false;
    suppressNotebookAutosave('tab-1', () => {
      insideSuppression = isNotebookAutosaveSuppressed('tab-1');
      scheduleNotebookAutosave('tab-1');
    });
    expect(insideSuppression).toBe(true);
    expect(isNotebookAutosaveSuppressed('tab-1')).toBe(false);
    expect(hasPendingNotebookAutosave('tab-1')).toBe(false);

    editNotebook('tab-1', 'pending 1');
    editNotebook('tab-2', 'pending 2');
    await flushAllNotebookAutosaves();

    expect(updateDocumentMock).toHaveBeenCalledTimes(2);
    expect(useNotebookStore.getState().isDirty('tab-1')).toBe(false);
    expect(useNotebookStore.getState().isDirty('tab-2')).toBe(false);
  });

  it('ignores stale Document-not-found error after cloudDocumentId is rebound and refreshes cloudStore on Document not found', async () => {
    seedCloudTab('tab-1', 'doc-1');
    editNotebook('tab-1', 'racing edit');
    const loadDocsSpy = vi
      .spyOn(useCloudStore.getState(), 'loadDocuments')
      .mockResolvedValue(undefined);

    let rejectUpdate!: (err: Error) => void;
    updateDocumentMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectUpdate = reject;
        })
    );

    const flushPromise = flushNotebookAutosave('tab-1');

    // Simulate useNotebookInitializer rebinding tab-1 to a recreated doc while old update was in flight
    useTabsStore.getState().setTabCloudDocumentId('tab-1', 'doc-recreated');
    rejectUpdate(new Error('Document not found: doc-1'));

    await flushPromise;
    expect(useNotebookStore.getState().saveErrors['tab-1']).toBeUndefined();

    // When tab-1 is still bound to doc-1 and Document not found happens, it triggers loadDocuments refresh
    seedCloudTab('tab-2', 'doc-2', 'Note 2');
    editNotebook('tab-2', 'still bound edit');
    updateDocumentMock.mockRejectedValueOnce(new Error('Document not found: doc-2'));
    await expect(flushNotebookAutosave('tab-2')).rejects.toThrow('Document not found: doc-2');
    expect(loadDocsSpy).toHaveBeenCalledTimes(1);
  });

  it('registers itself with documentFlusher so unmounted dirty notebooks report pending, flush, and release', async () => {
    seedCloudTab('tab-1', 'doc-1', 'Cold Note');
    editNotebook('tab-1', 'unmounted edit');

    const tab = useTabsStore.getState().tabs.find(t => t.id === 'tab-1')!;
    const pending = getPendingTabsToFlush([tab]);
    expect(pending).toHaveLength(1);
    expect(pending[0].flusher.id).toBe('notebook');

    await pending[0].flusher.flushTab(tab.id);
    expect(updateDocumentMock).toHaveBeenCalledTimes(1);
    expect(useNotebookStore.getState().isDirty('tab-1')).toBe(false);

    editNotebook('tab-1', 'second unmounted edit');
    await flushAllDocuments();
    expect(updateDocumentMock).toHaveBeenCalledTimes(2);
    expect(useNotebookStore.getState().isDirty('tab-1')).toBe(false);

    releaseDocumentTabs([tab]);
    expect(useNotebookStore.getState().notebooks['tab-1']).toBeUndefined();
  });

  it('reports active autosave timers as pending and cancels them in releaseDocumentTabs', async () => {
    seedCloudTab('tab-timer', 'doc-timer', 'Timer Note');
    const tab = useTabsStore.getState().tabs.find(t => t.id === 'tab-timer')!;
    expect(getPendingTabsToFlush([tab])).toHaveLength(0);

    scheduleNotebookAutosave('tab-timer');
    expect(hasPendingNotebookAutosave('tab-timer')).toBe(true);
    expect(getPendingTabsToFlush([tab]).map(entry => entry.flusher.id)).toEqual(['notebook']);

    releaseDocumentTabs([tab]);
    expect(hasPendingNotebookAutosave('tab-timer')).toBe(false);
    expect(useNotebookStore.getState().notebooks['tab-timer']).toBeUndefined();

    await vi.advanceTimersByTimeAsync(NOTEBOOK_AUTOSAVE_MAX_WAIT_MS + 1000);
    expect(updateDocumentMock).not.toHaveBeenCalled();
  });

  it('serializes flushes across two tabs bound to the same docId and marks both clean with one updateDocument call', async () => {
    seedCloudTab('tab-1', 'doc-shared', 'Shared Note');
    seedCloudTab('tab-2', 'doc-shared', 'Shared Note');

    const nextProse = {
      type: 'doc' as const,
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'shared edit' }] }]
    };
    useNotebookStore.getState().setNotebookDoc('tab-1', nextProse);
    useNotebookStore.getState().setNotebookDoc('tab-2', nextProse);

    let resolveUpdate!: (value: unknown) => void;
    updateDocumentMock.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveUpdate = resolve;
        })
    );

    const flush1 = flushNotebookAutosave('tab-1');
    const flush2 = flushNotebookAutosave('tab-2');
    expect(updateDocumentMock).toHaveBeenCalledTimes(1);

    resolveUpdate({
      id: 'doc-shared',
      userId: 'u1',
      name: 'Shared Note',
      type: 'notebook',
      content: JSON.stringify(useNotebookStore.getState().notebooks['tab-1']),
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-11-26T10:00:01.000Z'
    });

    await Promise.all([flush1, flush2]);
    expect(updateDocumentMock).toHaveBeenCalledTimes(1);
    expect(useNotebookStore.getState().isDirty('tab-1')).toBe(false);
    expect(useNotebookStore.getState().isDirty('tab-2')).toBe(false);
  });
});
