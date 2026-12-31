// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import type { CloudDocument } from '@shared/types/document.types';
import type {
  DocumentFlusher,
  HostDocumentTab,
  UpdateCloudDocumentInput
} from '@host/renderer/cloudDocuments';
import {
  createEmptyScene,
  DEFAULT_ELEMENT_STYLE,
  type TextElement
} from '@ext/whiteboard/shared/format';
import { serializeScene } from '@ext/whiteboard/shared/parse';

const updateDocumentMock = vi.fn();
const isSwitchingWorkspaceMock = vi.fn(() => false);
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
    updateCloudDocumentRecord: async (input: UpdateCloudDocumentInput) => {
      const { id, name, content, connectionId, database, baseContent } = input;
      const stored = mockHostStore.getState().documents.find(d => d.id === id);
      const doc = await updateDocumentMock(id, name, content, connectionId, database, baseContent);
      return { ...doc, name: name ?? stored?.name ?? doc.name };
    },
    isHostSwitchingWorkspace: () => isSwitchingWorkspaceMock(),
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
const { registerWhiteboardEditorHooks } =
  await import('@ext/whiteboard/renderer/tab/whiteboardEditorBridge');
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
        events.push(`save:${mockHostStore.getState().tabs[0].title}`);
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

  describe('what a save must not lose', () => {
    const rect = (id: string) => ({
      id,
      type: 'rectangle' as const,
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      angle: 0,
      seed: 1,
      groupIds: [],
      style: { ...DEFAULT_ELEMENT_STYLE }
    });
    const base = serializeScene(createEmptyScene());

    async function openBoard() {
      const tab = makeWbTab();
      mockHostStore.setState({ tabs: [tab] });
      const entry = await ensureManagedWhiteboardSession(tab.id, {
        scene: createEmptyScene(),
        rawContent: base,
        cloudDocumentId: 'doc-wb-1',
        readOnly: false
      });
      const draw = (id: string) =>
        entry!.session.commit(s => ({ ...s, elements: [...s.elements, rect(id)] }));
      return { tab, session: entry!.session, draw };
    }

    const savedDoc = (content: string): CloudDocument => ({
      id: 'doc-wb-1',
      userId: 'u1',
      name: 'Design Board',
      type: 'whiteboard',
      content,
      createdAt: '2026-11-27T00:00:00.000Z',
      updatedAt: '2026-11-27T00:01:00.000Z'
    });
    const sentIds = (call: number) =>
      JSON.parse(updateDocumentMock.mock.calls[call][2]).elements.map((e: { id: string }) => e.id);
    const reloadPage = () => window.dispatchEvent(new Event('beforeunload'));

    it('says which content it was made from, and leaves the name alone', async () => {
      const { tab, draw } = await openBoard();
      updateDocumentMock.mockImplementation(async (_id, _name, content) => savedDoc(content));
      draw('a');
      await saveWhiteboardNow(tab.id);
      const [, name, firstContent, , , baseContent] = updateDocumentMock.mock.calls[0];
      expect(name).toBeUndefined();
      expect(baseContent).toBe(base);
      draw('b');
      await saveWhiteboardNow(tab.id);
      expect(updateDocumentMock.mock.calls[1][5]).toBe(firstContent);
    });

    describe('while a text is being typed', () => {
      const commitTextEdit = vi.fn();
      let unregister: (() => void) | undefined;

      async function openBoardWithTextField() {
        const board = await openBoard();
        updateDocumentMock.mockImplementation(async (_id, _name, content) => savedDoc(content));
        commitTextEdit.mockReset();
        unregister = registerWhiteboardEditorHooks(board.tab.id, {
          isEditingText: () => true,
          commitTextEdit
        });
        return board;
      }
      afterEach(() => {
        unregister?.();
        unregister = undefined;
      });

      it('saves in the background without closing the text field', async () => {
        const { draw } = await openBoardWithTextField();
        draw('a');
        await vi.advanceTimersByTimeAsync(WHITEBOARD_AUTOSAVE_MAX_WAIT_MS);
        expect(sentIds(0)).toEqual(['a']);
        expect(commitTextEdit).not.toHaveBeenCalled();
      });

      it('leaves the text field open when more was drawn during a background save', async () => {
        const { draw } = await openBoardWithTextField();
        updateDocumentMock.mockImplementationOnce(async (_id, _name, content) => {
          draw('b');
          return savedDoc(content);
        });
        draw('a');
        await vi.advanceTimersByTimeAsync(2 * WHITEBOARD_AUTOSAVE_MAX_WAIT_MS);
        expect(sentIds(1)).toEqual(['a', 'b']);
        expect(commitTextEdit).not.toHaveBeenCalled();
      });

      it('takes the text over first when somebody saves or closes', async () => {
        const { tab, draw } = await openBoardWithTextField();
        commitTextEdit.mockImplementationOnce(() => draw('text'));
        draw('a');
        const saving = saveWhiteboardNow(tab.id);
        await vi.advanceTimersByTimeAsync(WHITEBOARD_AUTOSAVE_DEBOUNCE_MS);
        await saving;
        expect(sentIds(0)).toEqual(['a', 'text']);
      });

      it('takes the text over when somebody saves during a background save', async () => {
        const { tab, draw } = await openBoardWithTextField();
        let finishFirst!: () => void;
        updateDocumentMock.mockImplementationOnce(
          (_id, _name, content) =>
            new Promise(resolve => {
              finishFirst = () => resolve(savedDoc(content));
            })
        );
        draw('a');
        await vi.advanceTimersByTimeAsync(WHITEBOARD_AUTOSAVE_DEBOUNCE_MS);
        expect(commitTextEdit).not.toHaveBeenCalled();
        commitTextEdit.mockImplementationOnce(() => draw('text'));
        const saving = saveWhiteboardNow(tab.id);
        finishFirst();
        await vi.advanceTimersByTimeAsync(WHITEBOARD_AUTOSAVE_DEBOUNCE_MS);
        await saving;
        expect(sentIds(1)).toEqual(['a', 'text']);
      });
    });

    it('sends the pending save before a reload takes the page away', async () => {
      const { draw } = await openBoard();
      updateDocumentMock.mockImplementation(async (_id, _name, content) => savedDoc(content));
      draw('a');
      reloadPage();
      expect(updateDocumentMock).toHaveBeenCalledTimes(1);
      expect(sentIds(0)).toEqual(['a']);
    });

    it('sends what was drawn during a save, made from the content of that save', async () => {
      const { tab, draw } = await openBoard();
      let finishFirst!: () => void;
      updateDocumentMock.mockImplementationOnce(
        (_id, _name, content) =>
          new Promise(resolve => {
            finishFirst = () => resolve(savedDoc(content));
          })
      );
      updateDocumentMock.mockImplementation(async (_id, _name, content) => savedDoc(content));
      draw('a');
      const saving = saveWhiteboardNow(tab.id);
      draw('b');
      reloadPage();
      expect(updateDocumentMock).toHaveBeenCalledTimes(2);
      expect(sentIds(1)).toEqual(['a', 'b']);
      expect(updateDocumentMock.mock.calls[1][5]).toBe(updateDocumentMock.mock.calls[0][2]);
      finishFirst();
      await saving;
    });

    it('makes one document of a new board that is reloaded while it is first saved', async () => {
      const tab = { ...makeWbTab(), cloudDocumentId: undefined };
      mockHostStore.setState({ tabs: [tab] });
      const entry = await ensureManagedWhiteboardSession(tab.id, {
        scene: createEmptyScene(),
        rawContent: base,
        cloudDocumentId: undefined,
        readOnly: false
      });
      createDocumentMock.mockReset();
      updateDocumentMock.mockImplementation(async (_id, _name, content) => savedDoc(content));
      let finishFirst!: () => void;
      createDocumentMock.mockReturnValue(
        new Promise(resolve => {
          finishFirst = () => resolve(savedDoc(base));
        })
      );
      entry!.session.commit(s => ({ ...s, elements: [...s.elements, rect('a')] }));
      const saving = saveWhiteboardNow(tab.id);
      entry!.session.commit(s => ({ ...s, elements: [...s.elements, rect('b')] }));
      reloadPage();
      expect(createDocumentMock).toHaveBeenCalledTimes(1);
      finishFirst();
      await saving;
    });

    it('sends nothing on a reload when all is saved or the host leaves the workspace', async () => {
      const { draw } = await openBoard();
      reloadPage();
      draw('a');
      isSwitchingWorkspaceMock.mockReturnValueOnce(true);
      reloadPage();
      expect(updateDocumentMock).not.toHaveBeenCalled();
    });

    it('keeps the saved content for the next open when the tab closed meanwhile', async () => {
      const { tab, draw } = await openBoard();
      updateDocumentMock.mockImplementation(async (_id, _name, content) => {
        mockHostStore.setState({ tabs: [] });
        return savedDoc(content);
      });
      draw('a');
      await saveWhiteboardNow(tab.id);
      expect(mockHostStore.getState().documents[0]?.content).toContain('"a"');
    });

    it('refuses a board too large to open again, and says so', async () => {
      const { tab, session } = await openBoard();
      const text = 'x'.repeat(99_000);
      session.commit(s => ({
        ...s,
        elements: Array.from({ length: 102 }, (_, i) => ({
          ...rect(`t${i}`),
          type: 'text' as const,
          text,
          font: 'normal' as const,
          fontSize: 20,
          lineHeight: 1.25,
          align: 'left' as const,
          verticalAlign: 'top' as const,
          autoResize: true
        }))
      }));
      await expect(saveWhiteboardNow(tab.id)).rejects.toThrow('The most is 10,000,000');
      expect(updateDocumentMock).not.toHaveBeenCalled();
      expect(useWhiteboardStore.getState().entries[tab.id]?.saveError).toContain('10,000,000');
    });
  });
});
