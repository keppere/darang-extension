// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import type { CloudDocument } from '@shared/types/document.types';
import type { DocumentFlusher, HostDocumentTab } from '@host/renderer/cloudDocuments';
import {
  createEmptyScene,
  DEFAULT_ELEMENT_STYLE,
  type TextElement
} from '@ext/whiteboard/shared/format';
import { serializeScene } from '@ext/whiteboard/shared/parse';

const updateDocumentMock = vi.fn();
const createDocumentMock = vi.fn();

const mockHostStore = create<{
  documents: CloudDocument[];
  hasLoaded: boolean;
  error: string | null;
  loading: boolean;
  tabs: HostDocumentTab[];
}>(() => ({
  documents: [],
  hasLoaded: true,
  error: null,
  loading: false,
  tabs: []
}));

vi.mock('@host/renderer/cloudDocuments', async () => {
  const flusher = await vi.importActual<{
    registerDocumentFlusher: (f: DocumentFlusher) => () => void;
  }>('@renderer/utils/documentFlusher');
  return {
    useAuthLoading: () => false,
    useHostTabs: () => mockHostStore(s => s.tabs),
    useCloudDocuments: () => mockHostStore(s => s.documents),
    useCloudSyncStatus: () =>
      mockHostStore(useShallow(s => ({ hasLoaded: s.hasLoaded, error: s.error }))),
    getHostDocumentTab: (tabId: string) => mockHostStore.getState().tabs.find(t => t.id === tabId),
    listHostExtensionTabs: (kind: string) =>
      mockHostStore.getState().tabs.filter(t => t.extension?.kind === kind),
    isHostExtensionTabOpen: (tabId: string, kind: string) =>
      mockHostStore.getState().tabs.some(t => t.id === tabId && t.extension?.kind === kind),
    renameHostTab: (tabId: string, title: string) =>
      mockHostStore.setState(s => ({
        tabs: s.tabs.map(t => (t.id === tabId ? { ...t, title } : t))
      })),
    setHostTabCloudDocumentId: (tabId: string, docId: string) =>
      mockHostStore.setState(s => ({
        tabs: s.tabs.map(t =>
          t.id === tabId
            ? {
                ...t,
                cloudDocumentId: docId,
                extension: { kind: 'whiteboard', payload: { docId } }
              }
            : t
        )
      })),
    getCloudSyncState: () => ({
      documents: mockHostStore.getState().documents,
      hasLoaded: mockHostStore.getState().hasLoaded,
      loading: mockHostStore.getState().loading,
      error: mockHostStore.getState().error
    }),
    loadCloudDocuments: async () => undefined,
    upsertCloudDocument: (doc: CloudDocument, opts?: { clearError?: boolean }) =>
      mockHostStore.setState(s => ({
        documents: [doc, ...s.documents.filter(d => d.id !== doc.id)],
        ...(opts?.clearError ? { error: null } : {})
      })),
    isCloudDocumentBeingDeleted: () => false,
    isHostSyncOrAuthBusy: () => false,
    createCloudDocumentRecord: (input: {
      name: string;
      type: string;
      content: string;
      connectionId?: string;
      database?: string;
      id?: string;
    }) =>
      createDocumentMock(
        input.name,
        input.type,
        input.content,
        input.connectionId,
        input.database,
        input.id
      ),
    updateCloudDocumentRecord: (input: {
      id: string;
      name: string;
      content: string;
      connectionId?: string;
      database?: string;
    }) =>
      updateDocumentMock(input.id, input.name, input.content, input.connectionId, input.database),
    pushDocumentConflictNotice: vi.fn(),
    registerDocumentFlusher: flusher.registerDocumentFlusher
  };
});

const { useWhiteboardStore } = await import('@ext/whiteboard/renderer/whiteboard.store');
const { flushAllDocuments, getPendingTabsToFlush, releaseDocumentTabs } =
  await import('@renderer/utils/documentFlusher');
const {
  ensureManagedWhiteboardSession,
  releaseWhiteboardSession,
  replaceWhiteboardSceneFromRemote
} = await import('@ext/whiteboard/renderer/tab/whiteboardSessionRegistry');
const {
  cancelWhiteboardAutosave,
  flushWhiteboardAutosave,
  runWithWhiteboardFlushBarrier,
  runWithWhiteboardFlushBarriers,
  saveWhiteboardForUserAction,
  saveWhiteboardNow,
  WHITEBOARD_AUTOSAVE_DEBOUNCE_MS,
  WHITEBOARD_AUTOSAVE_MAX_WAIT_MS
} = await import('./whiteboardAutosave');

function makeWbTab(
  id = 'wb-tab-1',
  cloudDocumentId = 'doc-wb-1'
): Parameters<typeof getPendingTabsToFlush>[0][number] {
  return {
    id,
    title: 'Design Board',
    connectionId: '',
    sql: '',
    isRunning: false,
    isDirty: false,
    extension: { kind: 'whiteboard', payload: { docId: cloudDocumentId } },
    cloudDocumentId,
    pendingEdits: [],
    pendingDeletes: [],
    pendingInserts: []
  };
}

describe('whiteboardAutosave & documentFlusher integration', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mockHostStore.setState({
      documents: [],
      hasLoaded: true,
      error: null,
      loading: false,
      tabs: []
    });
    useWhiteboardStore.setState({ entries: {} });
  });

  afterEach(() => {
    cancelWhiteboardAutosave('wb-tab-1');
    releaseWhiteboardSession('wb-tab-1');
    cancelWhiteboardAutosave('wb-tab-2');
    releaseWhiteboardSession('wb-tab-2');
    vi.useRealTimers();
  });

  it('debounces commits at 800 ms, caps continuous edits at 5 s maxWait, and clears dirty on success', async () => {
    const tab = makeWbTab();
    mockHostStore.setState({ tabs: [tab] });
    const empty = createEmptyScene();
    const entry = await ensureManagedWhiteboardSession(tab.id, {
      scene: empty,
      rawContent: serializeScene(empty),
      cloudDocumentId: 'doc-wb-1',
      readOnly: false
    });
    expect(entry).toBeDefined();

    updateDocumentMock.mockImplementation(async (id, name, content) => ({
      id,
      userId: 'u1',
      name,
      type: 'whiteboard',
      content,
      createdAt: '2026-11-27T00:00:00.000Z',
      updatedAt: '2026-11-27T00:01:00.000Z'
    }));

    const committed = entry!.session.commit(s => ({
      ...s,
      elements: [
        {
          id: 'rect-1',
          type: 'rectangle',
          x: 0,
          y: 0,
          width: 100,
          height: 50,
          angle: 0,
          seed: 1,
          groupIds: [],
          style: { ...DEFAULT_ELEMENT_STYLE }
        }
      ]
    }));
    expect(committed).toBe(true);

    expect(getPendingTabsToFlush([tab]).map(p => p.tab.id)).toEqual([tab.id]);

    // Continuous edits keep delaying debounce until 5 s maxWait triggers a save.
    for (let elapsed = 0; elapsed < WHITEBOARD_AUTOSAVE_MAX_WAIT_MS - 500; elapsed += 500) {
      await vi.advanceTimersByTimeAsync(500);
      if (elapsed < WHITEBOARD_AUTOSAVE_MAX_WAIT_MS - 1000) {
        entry!.session.commit(s => ({
          ...s,
          elements: s.elements.map(el => ({ ...el, x: el.x + 1 }))
        }));
      }
    }
    await vi.advanceTimersByTimeAsync(WHITEBOARD_AUTOSAVE_DEBOUNCE_MS);

    expect(updateDocumentMock).toHaveBeenCalled();
    expect(entry!.session.isDirty()).toBe(false);
    expect(useWhiteboardStore.getState().entries[tab.id]?.saveError).toBeUndefined();

    releaseDocumentTabs([tab]);
    expect(useWhiteboardStore.getState().entries[tab.id]).toBeUndefined();
  });

  it('keeps saving locally over 1.8 MB with warnOversize & syncBlocked flags set', async () => {
    const tab = makeWbTab();
    mockHostStore.setState({ tabs: [tab] });
    const empty = createEmptyScene();
    const entry = await ensureManagedWhiteboardSession(tab.id, {
      scene: empty,
      rawContent: serializeScene(empty),
      cloudDocumentId: 'doc-wb-1',
      readOnly: false
    });

    updateDocumentMock.mockImplementation(async (id, name, content) => ({
      id,
      userId: 'u1',
      name,
      type: 'whiteboard',
      content,
      createdAt: '2026-11-27T00:00:00.000Z',
      updatedAt: '2026-11-27T00:01:00.000Z'
    }));

    const bigElements: TextElement[] = Array.from({ length: 24 }, (_, idx) => ({
      id: `txt-big-${idx}`,
      type: 'text',
      x: 0,
      y: idx * 30,
      width: 300,
      height: 24,
      angle: 0,
      seed: idx + 2,
      groupIds: [],
      text: 'x'.repeat(80_000),
      font: 'normal',
      fontSize: 16,
      lineHeight: 1.25,
      align: 'left',
      verticalAlign: 'top',
      autoResize: true,
      style: { ...DEFAULT_ELEMENT_STYLE }
    }));
    const committed = entry!.session.commit(s => ({
      ...s,
      elements: bigElements
    }));
    expect(committed).toBe(true);

    await flushAllDocuments();

    expect(updateDocumentMock).toHaveBeenCalledTimes(1);
    const storeState = useWhiteboardStore.getState().entries[tab.id];
    expect(storeState?.warnOversize).toBe(true);
    expect(storeState?.syncBlocked).toBe(true);
  });

  it('preserves dirty state and exposes saveError when local flush fails', async () => {
    const tab = makeWbTab();
    mockHostStore.setState({ tabs: [tab] });
    const empty = createEmptyScene();
    const entry = await ensureManagedWhiteboardSession(tab.id, {
      scene: empty,
      rawContent: serializeScene(empty),
      cloudDocumentId: 'doc-wb-1',
      readOnly: false
    });

    updateDocumentMock.mockRejectedValueOnce(new Error('SQLite busy'));

    const committed = entry!.session.commit(s => ({
      ...s,
      elements: [
        {
          id: 'rect-fail',
          type: 'rectangle',
          x: 10,
          y: 10,
          width: 40,
          height: 40,
          angle: 0,
          seed: 3,
          groupIds: [],
          style: { ...DEFAULT_ELEMENT_STYLE }
        }
      ]
    }));
    expect(committed).toBe(true);

    await expect(flushWhiteboardAutosave(tab.id)).rejects.toThrow('SQLite busy');
    expect(entry!.session.isDirty()).toBe(true);
    expect(useWhiteboardStore.getState().entries[tab.id]?.saveError).toBe('SQLite busy');
    expect(getPendingTabsToFlush([tab]).map(p => p.tab.id)).toEqual([tab.id]);
  });

  it('refuses to autosave or flush dirty session while loadError is active', async () => {
    const tab = makeWbTab();
    mockHostStore.setState({ tabs: [tab] });
    const empty = createEmptyScene();
    const entry = await ensureManagedWhiteboardSession(tab.id, {
      scene: empty,
      rawContent: serializeScene(empty),
      cloudDocumentId: 'doc-wb-1',
      readOnly: false
    });

    entry!.session.commit(s => ({
      ...s,
      elements: [
        {
          id: 'rect-load-err',
          type: 'rectangle',
          x: 0,
          y: 0,
          width: 40,
          height: 40,
          angle: 0,
          seed: 4,
          groupIds: [],
          style: { ...DEFAULT_ELEMENT_STYLE }
        }
      ]
    }));
    useWhiteboardStore.getState().setLoadError(tab.id, 'Invalid schema');

    expect(getPendingTabsToFlush([tab])).toEqual([]);
    await flushWhiteboardAutosave(tab.id);
    await saveWhiteboardForUserAction(tab.id);
    expect(updateDocumentMock).not.toHaveBeenCalled();
  });

  it('queues saves, Ctrl+S, and close flushes behind active conflict flush barrier', async () => {
    vi.useRealTimers();
    const tab = makeWbTab();
    mockHostStore.setState({ tabs: [tab] });
    const empty = createEmptyScene();
    const remoteScene: typeof empty = {
      ...empty,
      elements: [
        {
          id: 'r-cloud',
          type: 'rectangle',
          x: 5,
          y: 5,
          width: 40,
          height: 40,
          angle: 0,
          seed: 9,
          groupIds: [],
          style: { ...DEFAULT_ELEMENT_STYLE }
        }
      ]
    };
    const remoteSerialized = serializeScene(remoteScene);
    const entry = await ensureManagedWhiteboardSession(tab.id, {
      scene: empty,
      rawContent: serializeScene(empty),
      cloudDocumentId: 'doc-wb-1',
      readOnly: false
    });

    entry!.session.commit(s => ({
      ...s,
      elements: [
        {
          id: 'r-local',
          type: 'rectangle',
          x: 0,
          y: 0,
          width: 20,
          height: 20,
          angle: 0,
          seed: 10,
          groupIds: [],
          style: { ...DEFAULT_ELEMENT_STYLE }
        }
      ]
    }));

    updateDocumentMock.mockImplementation(async (id, name, content) => ({
      id,
      userId: 'u1',
      name,
      type: 'whiteboard',
      content,
      createdAt: '2026-11-27T00:00:00.000Z',
      updatedAt: '2026-11-27T02:00:00.000Z'
    }));

    let barrierEntered!: () => void;
    const barrierEnteredPromise = new Promise<void>(r => {
      barrierEntered = r;
    });
    let releaseBarrier!: () => void;
    const barrierGate = new Promise<void>(r => {
      releaseBarrier = r;
    });

    const barrierPromise = runWithWhiteboardFlushBarrier(tab.id, async () => {
      barrierEntered();
      await barrierGate;
      replaceWhiteboardSceneFromRemote(tab.id, remoteScene, {
        cloudDocumentId: 'doc-wb-1',
        savedContent: remoteSerialized,
        updatedAt: '2026-11-27T01:00:00.000Z',
        readOnly: false
      });
    });

    await barrierEnteredPromise;

    const saveNowPromise = saveWhiteboardNow(tab.id);
    const userSavePromise = saveWhiteboardForUserAction(tab.id);
    const closeFlushPromise = flushWhiteboardAutosave(tab.id);

    await Promise.resolve();
    await Promise.resolve();
    expect(updateDocumentMock).not.toHaveBeenCalled();

    releaseBarrier();
    await Promise.all([barrierPromise, saveNowPromise, userSavePromise, closeFlushPromise]);

    expect(entry!.session.getElements().map(e => e.id)).toEqual(['r-cloud']);
    expect(updateDocumentMock).not.toHaveBeenCalled();
  });

  it('runs barriers queued behind the same flush one at a time', async () => {
    const events: string[] = [];
    const gates: Array<() => void> = [];
    const hold = (name: string) => () =>
      new Promise<void>(resolve => {
        events.push(`start ${name}`);
        gates.push(() => {
          events.push(`end ${name}`);
          resolve();
        });
      });
    const releaseNext = async () => {
      gates.shift()?.();
      await vi.advanceTimersByTimeAsync(0);
    };

    const runs = ['a', 'b', 'c'].map(name => runWithWhiteboardFlushBarrier('wb-tab-1', hold(name)));
    await vi.advanceTimersByTimeAsync(0);
    expect(events).toEqual(['start a']);
    await releaseNext();
    expect(events).toEqual(['start a', 'end a', 'start b']);
    await releaseNext();
    await releaseNext();
    await Promise.all(runs);

    expect(events).toEqual(['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
  });

  it('holds barriers for all open whiteboard tabs on multi-tab rename without deadlocking', async () => {
    vi.useRealTimers();
    const tabB = makeWbTab('wb-tab-2', 'doc-wb-1');
    const tabA = makeWbTab('wb-tab-1', 'doc-wb-1');
    mockHostStore.setState({ tabs: [tabB, tabA] });

    const empty = createEmptyScene();
    const baseSerialized = serializeScene(empty);
    mockHostStore.setState({
      documents: [
        {
          id: 'doc-wb-1',
          userId: 'u1',
          name: 'Old Name',
          type: 'whiteboard',
          content: baseSerialized,
          createdAt: '2026-11-27T00:00:00.000Z',
          updatedAt: '2026-11-27T00:00:00.000Z'
        }
      ]
    });

    const entryA = await ensureManagedWhiteboardSession(tabA.id, {
      scene: empty,
      rawContent: baseSerialized,
      cloudDocumentId: 'doc-wb-1',
      readOnly: false
    });
    const entryB = await ensureManagedWhiteboardSession(tabB.id, {
      scene: empty,
      rawContent: baseSerialized,
      cloudDocumentId: 'doc-wb-1',
      readOnly: false
    });

    entryA!.session.commit(s => ({
      ...s,
      elements: [
        {
          id: 'r-a',
          type: 'rectangle',
          x: 0,
          y: 0,
          width: 10,
          height: 10,
          angle: 0,
          seed: 1,
          groupIds: [],
          style: { ...DEFAULT_ELEMENT_STYLE }
        }
      ]
    }));
    entryB!.session.commit(s => ({
      ...s,
      elements: [
        {
          id: 'r-b',
          type: 'rectangle',
          x: 20,
          y: 20,
          width: 10,
          height: 10,
          angle: 0,
          seed: 2,
          groupIds: [],
          style: { ...DEFAULT_ELEMENT_STYLE }
        }
      ]
    }));

    let releaseRenameMeta!: () => void;
    const renameMetaGate = new Promise<void>(r => {
      releaseRenameMeta = r;
    });
    let renameMetaStarted!: () => void;
    const renameMetaStartedPromise = new Promise<void>(r => {
      renameMetaStarted = r;
    });

    const events: string[] = [];
    updateDocumentMock.mockImplementation(async (id, name, content) => {
      if (content === undefined) {
        events.push('rename-meta-start');
        renameMetaStarted();
        await renameMetaGate;
        events.push('rename-meta-end');
      } else {
        events.push(`save:${String(name)}`);
      }
      return {
        id: String(id),
        userId: 'u1',
        name: String(name ?? 'Old Name'),
        type: 'whiteboard',
        content: String(content ?? baseSerialized),
        createdAt: '2026-11-27T00:00:00.000Z',
        updatedAt: '2026-11-27T03:00:00.000Z'
      };
    });

    const renamePromise = runWithWhiteboardFlushBarriers([tabA.id, tabB.id], async flushHeldTab => {
      for (const tabId of [tabA.id, tabB.id]) {
        await flushHeldTab(tabId);
      }
      await updateDocumentMock('doc-wb-1', 'New Name', undefined);
      mockHostStore.setState(s => ({
        tabs: s.tabs.map(t => ({ ...t, title: 'New Name' }))
      }));
    });
    await renameMetaStartedPromise;

    // Concurrent flush on tabB during rename metadata update must wait behind tabB's barrier.
    entryB!.session.commit(s => ({
      ...s,
      elements: [
        {
          id: 'r-b-during-rename',
          type: 'rectangle',
          x: 30,
          y: 30,
          width: 10,
          height: 10,
          angle: 0,
          seed: 3,
          groupIds: [],
          style: { ...DEFAULT_ELEMENT_STYLE }
        }
      ]
    }));
    const concurrentFlushB = flushWhiteboardAutosave(tabB.id);
    await Promise.resolve();
    await Promise.resolve();
    expect(events.filter(e => e.startsWith('save:')).length).toBe(2);

    releaseRenameMeta();
    await Promise.all([renamePromise, concurrentFlushB]);

    expect(events).toEqual([
      'save:Design Board',
      'save:Design Board',
      'rename-meta-start',
      'rename-meta-end',
      'save:New Name'
    ]);
    expect(mockHostStore.getState().tabs.map(t => t.title)).toEqual(['New Name', 'New Name']);
  });
});
