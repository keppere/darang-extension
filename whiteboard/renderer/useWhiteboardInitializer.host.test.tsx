// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import type { CloudDocument } from '@shared/types/document.types';
import type { DocumentConflictEvent } from '@shared/types/ipc.events';
import type {
  DocumentFlusher,
  HostDocumentTab,
  UpdateCloudDocumentInput
} from '@host/renderer/cloudDocuments';
import { createEmptyScene, type WhiteboardScene } from '@ext/whiteboard/shared/format';
import { serializeScene } from '@ext/whiteboard/shared/parse';

const createDocumentMock = vi.fn();
const updateDocumentMock = vi.fn();
const isSwitchingWorkspaceMock = vi.fn(() => false);
const listDocumentsMock = vi.fn();

interface MockHostState {
  authLoading: boolean;
  documents: CloudDocument[];
  hasLoaded: boolean;
  error: string | null;
  loading: boolean;
  tabs: HostDocumentTab[];
  notices: DocumentConflictEvent[];
}

function createHostFakeStore() {
  return create<MockHostState>(() => ({
    authLoading: false,
    documents: [],
    hasLoaded: true,
    error: null,
    loading: false,
    tabs: [],
    notices: []
  }));
}

function buildCloudHostMock(
  store: ReturnType<typeof createHostFakeStore>,
  registerDocumentFlusher: unknown
) {
  return {
    useAuthLoading: () => store(s => s.authLoading),
    useHostTabs: () => store(s => s.tabs),
    useCloudDocuments: () => store(s => s.documents),
    useCloudSyncStatus: () => store(useShallow(s => ({ hasLoaded: s.hasLoaded, error: s.error }))),
    getHostDocumentTab: (tabId: string) => store.getState().tabs.find(t => t.id === tabId),
    listHostExtensionTabs: (kind: string) =>
      store.getState().tabs.filter(t => t.extension?.kind === kind),
    isHostExtensionTabOpen: (tabId: string, kind: string) =>
      store.getState().tabs.some(t => t.id === tabId && t.extension?.kind === kind),
    renameHostTab: (tabId: string, title: string) =>
      store.setState(s => ({
        tabs: s.tabs.map(t => (t.id === tabId ? { ...t, title } : t))
      })),
    setHostTabCloudDocumentId: (tabId: string, docId: string) =>
      store.setState(s => ({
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
      documents: store.getState().documents,
      hasLoaded: store.getState().hasLoaded,
      loading: store.getState().loading,
      error: store.getState().error
    }),
    loadCloudDocuments: async () => {
      const docs = await listDocumentsMock();
      if (Array.isArray(docs)) {
        store.setState({ documents: docs, hasLoaded: true });
      }
    },
    upsertCloudDocument: (doc: CloudDocument, opts?: { clearError?: boolean }) =>
      store.setState(s => ({
        documents: [doc, ...s.documents.filter(d => d.id !== doc.id)],
        ...(opts?.clearError ? { error: null } : {})
      })),
    isCloudDocumentBeingDeleted: () => false,
    isHostSyncOrAuthBusy: () => store.getState().authLoading,
    createCloudDocumentRecord: (input: {
      name: string;
      type: string;
      content: string;
      connectionId?: string;
      database?: string;
      id?: string;
    }) =>
      input.id !== undefined
        ? createDocumentMock(
            input.name,
            input.type,
            input.content,
            input.connectionId,
            input.database,
            input.id
          )
        : createDocumentMock(
            input.name,
            input.type,
            input.content,
            input.connectionId,
            input.database
          ),
    updateCloudDocumentRecord: async (input: UpdateCloudDocumentInput) => {
      const { id, name, content, connectionId, database, baseContent } = input;
      const stored = mockHostStore.getState().documents.find(d => d.id === id);
      const doc = await updateDocumentMock(id, name, content, connectionId, database, baseContent);
      return { ...doc, name: name ?? stored?.name ?? doc.name };
    },
    isHostSwitchingWorkspace: () => isSwitchingWorkspaceMock(),
    pushDocumentConflictNotice: (event: DocumentConflictEvent) =>
      store.setState(s => ({ notices: [...s.notices, event] })),
    registerDocumentFlusher
  };
}

const mockHostStore = createHostFakeStore();

vi.mock('@host/renderer/cloudDocuments', async () => {
  const flusher = await vi.importActual<{
    registerDocumentFlusher: (f: DocumentFlusher) => () => void;
  }>('@renderer/utils/documentFlusher');
  return buildCloudHostMock(mockHostStore, flusher.registerDocumentFlusher);
});

const { useWhiteboardInitializer, reloadWhiteboardTab } =
  await import('./useWhiteboardInitializer');
const { useWhiteboardStore } = await import('@ext/whiteboard/renderer/whiteboard.store');
const { getManagedWhiteboard, releaseWhiteboardSession } =
  await import('@ext/whiteboard/renderer/tab/whiteboardSessionRegistry');
const {
  registerWhiteboardEditorHooks,
  setWhiteboardInteractionActivity,
  setWhiteboardPointerGestureActive
} = await import('@ext/whiteboard/renderer/tab/whiteboardEditorBridge');
const {
  cancelWhiteboardAutosave,
  flushWhiteboardAutosave,
  runWithWhiteboardFlushBarriers,
  saveWhiteboardForUserAction,
  saveWhiteboardNow
} = await import('@ext/whiteboard/renderer/whiteboardAutosave');

function InitProbe({ authInitialized = true }: { authInitialized?: boolean }) {
  useWhiteboardInitializer(authInitialized);
  return null;
}

const makeSceneWithRect = (id: string): WhiteboardScene => ({
  ...createEmptyScene(),
  elements: [
    {
      id,
      type: 'rectangle',
      x: 10,
      y: 20,
      width: 120,
      height: 80,
      angle: 0,
      seed: 1,
      groupIds: [],
      style: {
        stroke: 'default',
        fill: 'transparent',
        fillStyle: 'hachure',
        strokeWidth: 2,
        strokeStyle: 'solid',
        roughness: 1,
        corners: 'round'
      }
    }
  ]
});

const cloudWb = (
  id: string,
  name: string,
  content: string,
  updatedAt = '2026-11-27T01:00:00.000Z'
): CloudDocument => ({
  id,
  userId: 'u1',
  name,
  type: 'whiteboard',
  content,
  createdAt: '2026-11-27T00:00:00.000Z',
  updatedAt
});

const wbTab = (id = 'wb-tab-1', docId = 'doc-wb-1', title = 'Architecture'): HostDocumentTab => ({
  id,
  title,
  connectionId: '',
  extension: { kind: 'whiteboard', payload: { docId } },
  cloudDocumentId: docId
});

describe('useWhiteboardInitializer', () => {
  // Loaded on the first board in the app. On a busy machine that takes longer than one waitFor.
  beforeAll(async () => {
    await Promise.all([
      import('./whiteboardRuntime'),
      import('@ext/whiteboard/renderer/core/session'),
      import('@ext/whiteboard/renderer/render/measureEnv')
    ]);
  }, 60_000);

  beforeEach(() => {
    vi.resetAllMocks();
    mockHostStore.setState({
      authLoading: false,
      documents: [],
      hasLoaded: true,
      error: null,
      loading: false,
      tabs: [],
      notices: []
    });
    useWhiteboardStore.setState({ entries: {} });
  });

  afterEach(() => {
    for (const id of ['wb-tab-1', 'wb-tab-2', 'wb-tab-a', 'wb-tab-b']) {
      cancelWhiteboardAutosave(id);
      releaseWhiteboardSession(id);
    }
    cleanup();
  });

  it('loads valid whiteboards safely under React StrictMode and never creates empty scene on parse error', async () => {
    mockHostStore.setState({
      documents: [cloudWb('doc-wb-bad', 'Broken', '{not valid json')],
      hasLoaded: true,
      tabs: [wbTab('wb-tab-1', 'doc-wb-bad', 'Broken')]
    });

    render(
      <StrictMode>
        <InitProbe />
      </StrictMode>
    );

    await vi.waitFor(() => {
      expect(useWhiteboardStore.getState().entries['wb-tab-1']?.loadError).toBeTruthy();
    });
    expect(getManagedWhiteboard('wb-tab-1')).toBeUndefined();
  });

  it('opens newer format versions as read-only view mode', async () => {
    const newer = JSON.stringify({
      type: 'darang-whiteboard',
      version: 99,
      elements: []
    });
    mockHostStore.setState({
      documents: [cloudWb('doc-wb-v99', 'Future Board', newer)],
      hasLoaded: true,
      tabs: [wbTab('wb-tab-1', 'doc-wb-v99', 'Future Board')]
    });

    render(<InitProbe />);

    await vi.waitFor(() => {
      expect(getManagedWhiteboard('wb-tab-1')).toBeDefined();
    });
    expect(getManagedWhiteboard('wb-tab-1')?.session.isReadOnly()).toBe(true);
    expect(useWhiteboardStore.getState().entries['wb-tab-1']?.readOnly).toBe(true);
    expect(useWhiteboardStore.getState().entries['wb-tab-1']?.readOnlyVersion).toBe(99);
  });

  it('defers clean remote reload during active pointer gesture then applies and clears undo history', async () => {
    const initial = serializeScene(makeSceneWithRect('initial-rect'));
    mockHostStore.setState({
      documents: [cloudWb('doc-wb-1', 'Arch', initial)],
      hasLoaded: true,
      tabs: [wbTab('wb-tab-1', 'doc-wb-1', 'Arch')]
    });

    render(<InitProbe />);
    await vi.waitFor(() => expect(getManagedWhiteboard('wb-tab-1')).toBeDefined());

    const managed = getManagedWhiteboard('wb-tab-1')!;
    // Build undo history then mark clean (with pending timer cancelled) so local is clean with history.
    managed.session.commit(() => makeSceneWithRect('prior-edit'));
    cancelWhiteboardAutosave('wb-tab-1');
    managed.session.markSaved();
    expect(managed.session.canUndo()).toBe(true);

    // Start a pointer gesture on the canvas before remote update lands.
    setWhiteboardPointerGestureActive('wb-tab-1', true);

    const remoteUpdated = serializeScene(makeSceneWithRect('remote-rect'));
    act(() => {
      mockHostStore.setState({
        documents: [cloudWb('doc-wb-1', 'Arch Remote', remoteUpdated, '2026-11-27T02:00:00.000Z')]
      });
    });

    // Must NOT clobber scene while pointer gesture is active.
    await new Promise(r => setTimeout(r, 20));
    expect(managed.session.getElements()[0].id).toBe('prior-edit');

    // Finishing the gesture triggers reconciliation: scene updates and undo history resets.
    act(() => {
      setWhiteboardPointerGestureActive('wb-tab-1', false);
    });

    await vi.waitFor(() => {
      expect(getManagedWhiteboard('wb-tab-1')?.session.getElements()[0].id).toBe('remote-rect');
    });
    expect(managed.session.canUndo()).toBe(false);
    expect(mockHostStore.getState().tabs[0].title).toBe('Arch Remote');
  });

  it('updates tab title on remote rename without clearing undo history', async () => {
    const unregister = registerWhiteboardEditorHooks('wb-tab-1', {});
    const initial = serializeScene(makeSceneWithRect('rect-initial'));
    const committedContent = serializeScene(makeSceneWithRect('rect-1'));
    mockHostStore.setState({
      documents: [cloudWb('doc-wb-1', 'Original Name', initial)],
      hasLoaded: true,
      tabs: [wbTab('wb-tab-1', 'doc-wb-1', 'Original Name')]
    });

    render(<InitProbe />);
    await vi.waitFor(() => expect(getManagedWhiteboard('wb-tab-1')).toBeDefined());
    const managed = getManagedWhiteboard('wb-tab-1')!;
    managed.session.commit(() => makeSceneWithRect('rect-1'));
    cancelWhiteboardAutosave('wb-tab-1');
    managed.session.markSaved();
    expect(managed.session.canUndo()).toBe(true);

    act(() => {
      mockHostStore.setState({
        documents: [
          cloudWb('doc-wb-1', 'Renamed Board', committedContent, '2026-11-27T03:00:00.000Z')
        ]
      });
    });

    await vi.waitFor(() => {
      expect(mockHostStore.getState().tabs[0].title).toBe('Renamed Board');
    });
    expect(managed.session.canUndo()).toBe(true);
    unregister();
  });

  it('forks a conflict copy when dirty local board diverges from incoming cloud revision', async () => {
    const initial = serializeScene(makeSceneWithRect('base-rect'));
    mockHostStore.setState({
      documents: [cloudWb('doc-wb-1', 'Design', initial)],
      hasLoaded: true,
      tabs: [wbTab('wb-tab-1', 'doc-wb-1', 'Design')]
    });

    render(<InitProbe />);
    await vi.waitFor(() => expect(getManagedWhiteboard('wb-tab-1')).toBeDefined());

    const managed = getManagedWhiteboard('wb-tab-1')!;
    managed.session.commit(() => makeSceneWithRect('local-dirty-rect'));
    expect(managed.session.isDirty()).toBe(true);

    createDocumentMock.mockResolvedValueOnce(
      cloudWb(
        'doc-conflict-1',
        'Design (conflict)',
        serializeScene(makeSceneWithRect('local-dirty-rect'))
      )
    );

    const remoteNext = serializeScene(makeSceneWithRect('remote-winner-rect'));
    act(() => {
      mockHostStore.setState({
        documents: [cloudWb('doc-wb-1', 'Design', remoteNext, '2026-11-27T04:00:00.000Z')]
      });
    });

    await vi.waitFor(() => {
      expect(createDocumentMock).toHaveBeenCalledTimes(1);
      expect(mockHostStore.getState().notices).toHaveLength(1);
      expect(getManagedWhiteboard('wb-tab-1')?.session.getElements()[0].id).toBe(
        'remote-winner-rect'
      );
    });
    expect(createDocumentMock).toHaveBeenCalledWith(
      expect.stringContaining('Design (conflict '),
      'whiteboard',
      expect.stringContaining('local-dirty-rect'),
      undefined,
      undefined
    );
    expect(mockHostStore.getState().notices).toHaveLength(1);
    expect(mockHostStore.getState().notices[0]).toMatchObject({
      documentId: 'doc-wb-1',
      conflictCopyId: 'doc-conflict-1',
      type: 'whiteboard'
    });
    expect(managed.session.getElements()[0].id).toBe('remote-winner-rect');
  });

  it('puts what is drawn while the conflict copy is written into the copy', async () => {
    const base = serializeScene(createEmptyScene());
    mockHostStore.setState({
      documents: [cloudWb('doc-wb-1', 'Arch', base, '2026-11-27T01:00:00.000Z')],
      hasLoaded: true,
      tabs: [wbTab('wb-tab-1', 'doc-wb-1', 'Arch')]
    });
    render(<InitProbe />);
    await vi.waitFor(() => expect(getManagedWhiteboard('wb-tab-1')).toBeDefined());
    const managed = getManagedWhiteboard('wb-tab-1')!;
    managed.session.commit(() => makeSceneWithRect('first'));

    const copy = (content: string) =>
      cloudWb('doc-copy', 'Arch (conflict)', content, '2026-11-27T02:00:00.000Z');
    createDocumentMock.mockImplementationOnce(async (_name, _type, content) => {
      managed.session.commit(() => makeSceneWithRect('drawn-meanwhile'));
      return copy(content);
    });
    updateDocumentMock.mockImplementation(async (_id, _name, content) => copy(content));
    act(() => {
      const remote = serializeScene(makeSceneWithRect('remote'));
      mockHostStore.setState({
        documents: [cloudWb('doc-wb-1', 'Arch', remote, '2026-11-27T02:00:00.000Z')]
      });
    });

    await vi.waitFor(() => expect(managed.session.getElements()[0].id).toBe('remote'));
    const stored = mockHostStore.getState().documents.find(d => d.id === 'doc-copy');
    expect(stored?.content).toContain('drawn-meanwhile');
  });

  it('waits for in-flight autosave flush before reconciling incoming cloud updates', async () => {
    const base = serializeScene(createEmptyScene());
    const localNext = serializeScene(makeSceneWithRect('r-local'));
    const cloudNext = serializeScene(makeSceneWithRect('r-cloud'));
    mockHostStore.setState({
      documents: [cloudWb('doc-wb-1', 'Arch', base, '2026-11-27T01:00:00.000Z')],
      hasLoaded: true,
      tabs: [wbTab('wb-tab-1', 'doc-wb-1', 'Arch')]
    });

    render(<InitProbe />);
    await vi.waitFor(() => expect(getManagedWhiteboard('wb-tab-1')).toBeDefined());

    const managed = getManagedWhiteboard('wb-tab-1')!;
    managed.session.commit(() => makeSceneWithRect('r-local'));

    let resolveSave!: (doc: CloudDocument) => void;
    updateDocumentMock.mockImplementationOnce(
      () =>
        new Promise<CloudDocument>(r => {
          resolveSave = r;
        })
    );
    createDocumentMock.mockResolvedValueOnce(
      cloudWb('doc-conflict-inflight', 'Arch (conflict)', localNext, '2026-11-27T02:00:00.000Z')
    );

    const savePromise = saveWhiteboardNow('wb-tab-1');

    // Cloud revision arrives while performSave is awaiting doc:update
    act(() => {
      mockHostStore.setState({
        documents: [cloudWb('doc-wb-1', 'Arch', cloudNext, '2026-11-27T02:00:00.000Z')]
      });
    });

    // Session must NOT be replaced before the in-flight save settles
    await new Promise(r => setTimeout(r, 20));
    expect(managed.session.getElements().map(e => e.id)).toEqual(['r-local']);

    await act(async () => {
      resolveSave(cloudWb('doc-wb-1', 'Arch', localNext, '2026-11-27T02:30:00.000Z'));
      await savePromise;
    });

    // Neither live session nor savedContent may diverge from each other
    const storeEntry = useWhiteboardStore.getState().entries['wb-tab-1'];
    expect(storeEntry?.savedContent).toBe(serializeScene(managed.session.getScene()));
  });

  it('renaming a dirty whiteboard locally preserves edits without forking a conflict copy', async () => {
    const base = serializeScene(createEmptyScene());
    const dirtyContent = serializeScene(makeSceneWithRect('r-unsaved'));
    mockHostStore.setState({
      documents: [cloudWb('doc-wb-1', 'Old Name', base, '2026-11-27T01:00:00.000Z')],
      hasLoaded: true,
      tabs: [wbTab('wb-tab-1', 'doc-wb-1', 'Old Name')]
    });

    render(<InitProbe />);
    await vi.waitFor(() => expect(getManagedWhiteboard('wb-tab-1')).toBeDefined());

    const managed = getManagedWhiteboard('wb-tab-1')!;
    managed.session.commit(() => makeSceneWithRect('r-unsaved'));
    updateDocumentMock.mockImplementation(async (id, name, content) =>
      cloudWb(
        String(id),
        String(name ?? 'New Name'),
        String(content ?? dirtyContent),
        '2026-11-27T02:00:00.000Z'
      )
    );

    await act(async () => {
      await runWithWhiteboardFlushBarriers(['wb-tab-1'], async flushHeldTab => {
        await flushHeldTab('wb-tab-1');
        const updated = await updateDocumentMock('doc-wb-1', 'New Name', undefined);
        mockHostStore.setState(s => ({
          documents: [updated, ...s.documents.filter(d => d.id !== updated.id)],
          tabs: s.tabs.map(t => (t.id === 'wb-tab-1' ? { ...t, title: 'New Name' } : t))
        }));
      });
    });

    expect(createDocumentMock).not.toHaveBeenCalled();
    expect(mockHostStore.getState().notices).toHaveLength(0);
    expect(managed.session.getElements().map(e => e.id)).toEqual(['r-unsaved']);
    expect(mockHostStore.getState().tabs[0].title).toBe('New Name');
  });

  it('does not leak a session or store entry if tab closes while reloadWhiteboardTab awaits loadDocuments', async () => {
    const base = serializeScene(createEmptyScene());
    mockHostStore.setState({
      documents: [],
      hasLoaded: false,
      tabs: [wbTab('wb-tab-1', 'doc-wb-1', 'Board')]
    });
    createDocumentMock.mockImplementation(async (name, type, content) =>
      cloudWb(`sys-${String(name)}`, String(name), String(content))
    );

    let resolveList!: (docs: CloudDocument[]) => void;
    listDocumentsMock.mockImplementationOnce(
      () =>
        new Promise<CloudDocument[]>(r => {
          resolveList = r;
        })
    );

    const reloadPromise = reloadWhiteboardTab('wb-tab-1');
    await vi.waitFor(() => expect(resolveList).toBeTypeOf('function'));
    releaseWhiteboardSession('wb-tab-1');
    mockHostStore.setState({ tabs: [] });

    await act(async () => {
      resolveList([cloudWb('doc-wb-1', 'Board', base)]);
      await reloadPromise;
    });

    expect(getManagedWhiteboard('wb-tab-1')).toBeUndefined();
    expect(useWhiteboardStore.getState().entries['wb-tab-1']).toBeUndefined();
  });

  it('blocks saveNow, Ctrl+S, and close flush while conflict-copy creation holds the barrier', async () => {
    const initial = serializeScene(makeSceneWithRect('base-rect'));
    mockHostStore.setState({
      documents: [cloudWb('doc-wb-1', 'Board', initial)],
      hasLoaded: true,
      tabs: [wbTab('wb-tab-1', 'doc-wb-1', 'Board')]
    });

    render(<InitProbe />);
    await vi.waitFor(() => expect(getManagedWhiteboard('wb-tab-1')).toBeDefined());

    const managed = getManagedWhiteboard('wb-tab-1')!;
    managed.session.commit(() => makeSceneWithRect('r-local'));

    let createStarted!: () => void;
    const createStartedPromise = new Promise<void>(r => {
      createStarted = r;
    });
    let resolveCreate!: (doc: CloudDocument) => void;
    createDocumentMock.mockImplementationOnce(
      () =>
        new Promise<CloudDocument>(r => {
          createStarted();
          resolveCreate = r;
        })
    );
    updateDocumentMock.mockImplementation(async (id, name, content) =>
      cloudWb(String(id), String(name), String(content), '2026-11-27T05:00:00.000Z')
    );

    const remoteNext = serializeScene(makeSceneWithRect('r-cloud'));
    act(() => {
      mockHostStore.setState({
        documents: [cloudWb('doc-wb-1', 'Board', remoteNext, '2026-11-27T04:00:00.000Z')]
      });
    });

    await createStartedPromise;

    const pSaveNow = saveWhiteboardNow('wb-tab-1');
    const pCtrlS = saveWhiteboardForUserAction('wb-tab-1');
    const pClose = flushWhiteboardAutosave('wb-tab-1');

    await Promise.resolve();
    await Promise.resolve();
    expect(updateDocumentMock).not.toHaveBeenCalled();

    await act(async () => {
      resolveCreate(
        cloudWb('doc-conflict-1', 'Board (conflict)', serializeScene(makeSceneWithRect('r-local')))
      );
      await Promise.all([pSaveNow, pCtrlS, pClose]);
    });

    expect(managed.session.getElements().map(e => e.id)).toEqual(['r-cloud']);
    expect(mockHostStore.getState().documents.find(d => d.id === 'doc-wb-1')?.content).toBe(
      remoteNext
    );
    expect(updateDocumentMock).not.toHaveBeenCalled();
  });

  it('commits and recreates open text edit on remote delete, and avoids loadError on corrupt update while text editing', async () => {
    const initial = serializeScene(createEmptyScene());
    mockHostStore.setState({
      documents: [cloudWb('doc-wb-1', 'Notes', initial, '2026-11-27T01:00:00.000Z')],
      hasLoaded: true,
      tabs: [wbTab('wb-tab-1', 'doc-wb-1', 'Notes')]
    });

    render(<InitProbe />);
    await vi.waitFor(() => expect(getManagedWhiteboard('wb-tab-1')).toBeDefined());
    const managed = getManagedWhiteboard('wb-tab-1')!;

    // Simulate active <TextEditorOverlay> draft not yet committed to session.
    const host = document.createElement('div');
    document.body.appendChild(host);
    const mountOverlay = (draftText: string, elementId: string) => {
      const textarea = document.createElement('textarea');
      textarea.dataset.testid = 'whiteboard-text-editor';
      host.replaceChildren(textarea);
      setWhiteboardInteractionActivity('wb-tab-1', { isGestureActive: false, isEditingText: true });
      textarea.addEventListener(
        'whiteboard:commit-text-edit',
        () => {
          textarea.remove();
          managed.session.commit(s => ({
            ...s,
            elements: [
              ...s.elements,
              {
                id: elementId,
                type: 'text',
                x: 0,
                y: 0,
                width: 100,
                height: 24,
                angle: 0,
                seed: 5,
                groupIds: [],
                text: draftText,
                font: 'normal',
                fontSize: 16,
                lineHeight: 1.25,
                align: 'left',
                verticalAlign: 'top',
                autoResize: true,
                style: makeSceneWithRect('s').elements[0].style
              }
            ]
          }));
          setWhiteboardInteractionActivity('wb-tab-1', {
            isGestureActive: false,
            isEditingText: false
          });
        },
        { once: true }
      );
    };

    const unregisterHooks = registerWhiteboardEditorHooks('wb-tab-1', {
      getContainer: () => host
    });

    // Case 1: Remote delete while typing -> must commit draft & recreate, NOT set loadError.
    mountOverlay('Remote delete draft', 'txt-unsaved-1');
    createDocumentMock.mockImplementationOnce(async (_name, _type, content) =>
      cloudWb('doc-wb-1', 'Notes', String(content), '2026-11-27T02:00:00.000Z')
    );
    act(() => {
      mockHostStore.setState({ documents: [] });
    });

    await vi.waitFor(() => expect(createDocumentMock).toHaveBeenCalledTimes(1));
    expect(useWhiteboardStore.getState().entries['wb-tab-1']?.loadError).toBeUndefined();
    expect(String(createDocumentMock.mock.calls[0][2])).toContain('Remote delete draft');

    // Case 2: Corrupt remote update arrives while text edit is open -> must NOT set loadError.
    mountOverlay('Corrupt update draft', 'txt-unsaved-2');
    act(() => {
      mockHostStore.setState({
        documents: [cloudWb('doc-wb-1', 'Notes', '{corrupt-json', '2026-11-27T03:00:00.000Z')]
      });
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(useWhiteboardStore.getState().entries['wb-tab-1']?.loadError).toBeUndefined();

    updateDocumentMock.mockImplementation(async (id, name, content) =>
      cloudWb(String(id), String(name), String(content), '2026-11-27T04:00:00.000Z')
    );
    await flushWhiteboardAutosave('wb-tab-1');
    expect(updateDocumentMock).toHaveBeenCalledWith(
      'doc-wb-1',
      undefined,
      expect.stringContaining('Corrupt update draft'),
      undefined,
      undefined,
      expect.any(String)
    );

    unregisterHooks();
    host.remove();
  });

  it('keeps whiteboard runtime unloaded when no whiteboard tab exists, and loads + registers flusher once opened', async () => {
    vi.resetModules();
    const freshHostStore = createHostFakeStore();
    let runtimeLoaded = false;
    let autosaveLoaded = false;

    vi.doMock('@host/renderer/cloudDocuments', async () => {
      const flusher = await vi.importActual<{
        registerDocumentFlusher: (f: DocumentFlusher) => () => void;
      }>('@renderer/utils/documentFlusher');
      return buildCloudHostMock(freshHostStore, flusher.registerDocumentFlusher);
    });
    vi.doMock('@ext/whiteboard/renderer/whiteboardRuntime', async () => {
      runtimeLoaded = true;
      return vi.importActual('@ext/whiteboard/renderer/whiteboardRuntime');
    });
    vi.doMock('@ext/whiteboard/renderer/whiteboardAutosave', async () => {
      autosaveLoaded = true;
      return vi.importActual('@ext/whiteboard/renderer/whiteboardAutosave');
    });

    await import('@ext/registry/testing/registerSharedContributions');
    const freshFlusher = await import('@renderer/utils/documentFlusher');
    const freshDocKinds = await import('@renderer/utils/documentKinds');
    const freshHook = await import('./useWhiteboardInitializer');

    // Eager entry helpers must NOT pull in whiteboard autosave/session/parse runtimes.
    expect(freshDocKinds.seedDocumentContent('whiteboard', 'Empty')).toContain(
      '"darang-whiteboard"'
    );
    expect(runtimeLoaded).toBe(false);
    expect(autosaveLoaded).toBe(false);

    function LazyProbe() {
      freshHook.useWhiteboardInitializer(true);
      return null;
    }

    // With zero whiteboard tabs open, runtime stays unloaded and flusher list does not include whiteboard.
    freshHostStore.setState({ tabs: [] });
    render(<LazyProbe />);
    await Promise.resolve();
    expect(runtimeLoaded).toBe(false);
    expect(autosaveLoaded).toBe(false);
    await expect(freshFlusher.flushAllDocuments()).resolves.toBeUndefined();

    // Opening a whiteboard tab lazily loads whiteboardRuntime + registers its document flusher.
    act(() => {
      freshHostStore.setState({
        tabs: [wbTab('wb-lazy-1', 'doc-wb-lazy', 'Lazy')]
      });
    });

    await vi.waitFor(() => {
      expect(runtimeLoaded).toBe(true);
      expect(autosaveLoaded).toBe(true);
      expect(freshFlusher.getPendingTabsToFlush([])).toEqual([]);
    });

    vi.doUnmock('@host/renderer/cloudDocuments');
    vi.doUnmock('@ext/whiteboard/renderer/whiteboardRuntime');
    vi.doUnmock('@ext/whiteboard/renderer/whiteboardAutosave');
    vi.resetModules();
  });

  it('preserves concurrent rename made while lazy session creation awaits in reloadWhiteboardTab and reconcileAllWhiteboards', async () => {
    const base = serializeScene(createEmptyScene());
    updateDocumentMock.mockImplementation(async (id, name, content) =>
      cloudWb(String(id), String(name), String(content ?? base), '2026-11-27T02:00:00.000Z')
    );

    const runLazyRace = async (mode: 'reload' | 'reconcileAll') => {
      vi.resetModules();
      const freshHostStore = createHostFakeStore();
      let releaseSessionImport!: () => void;
      const sessionGate = new Promise<void>(r => {
        releaseSessionImport = r;
      });
      let sessionImportCount = 0;

      vi.doMock('@host/renderer/cloudDocuments', async () => {
        const flusher = await vi.importActual<{
          registerDocumentFlusher: (f: DocumentFlusher) => () => void;
        }>('@renderer/utils/documentFlusher');
        return buildCloudHostMock(freshHostStore, flusher.registerDocumentFlusher);
      });
      vi.doMock('@ext/whiteboard/renderer/core/session', async () => {
        sessionImportCount += 1;
        await sessionGate;
        return vi.importActual('@ext/whiteboard/renderer/core/session');
      });

      const freshWb = await import('@ext/whiteboard/renderer/whiteboard.store');
      const freshRuntime = await import('./whiteboardRuntime');
      const freshAutosave = await import('./whiteboardAutosave');
      const freshRegistry = await import('@ext/whiteboard/renderer/tab/whiteboardSessionRegistry');

      const docId = mode === 'reload' ? 'doc-wb-1' : 'doc-wb-2';
      const tabId = mode === 'reload' ? 'wb-tab-1' : 'wb-tab-2';
      const oldTitle = mode === 'reload' ? 'Old Title' : 'Old All';
      const newTitle = mode === 'reload' ? 'New Title' : 'New All';

      freshWb.useWhiteboardStore.setState({ entries: {} });
      freshHostStore.setState({
        authLoading: false,
        documents: [cloudWb(docId, oldTitle, base, '2026-11-27T01:00:00.000Z')],
        hasLoaded: true,
        error: null,
        tabs: [wbTab(tabId, docId, oldTitle)]
      });

      const pending =
        mode === 'reload'
          ? freshRuntime.reloadWhiteboardTab(tabId)
          : freshRuntime.reconcileAllWhiteboards({
              seenRevisions: new Map(),
              inFlight: new Set(),
              deferredTabs: new Set(),
              isCancelled: () => false,
              isUnmounted: () => false
            });

      await vi.waitFor(() => expect(sessionImportCount).toBe(1));
      await freshAutosave.runWithWhiteboardFlushBarriers([tabId], async flushHeldTab => {
        await flushHeldTab(tabId);
        const updated = await updateDocumentMock(docId, newTitle, undefined);
        freshHostStore.setState(s => ({
          documents: [updated, ...s.documents.filter(d => d.id !== updated.id)],
          tabs: s.tabs.map(t => (t.id === tabId ? { ...t, title: newTitle } : t))
        }));
      });
      expect(freshHostStore.getState().tabs[0].title).toBe(newTitle);

      releaseSessionImport();
      await pending;
      expect(freshHostStore.getState().tabs[0].title).toBe(newTitle);
      freshRegistry.releaseWhiteboardSession(tabId);
      vi.doUnmock('@ext/whiteboard/renderer/core/session');
      vi.doUnmock('@host/renderer/cloudDocuments');
    };

    await runLazyRace('reload');
    await runLazyRace('reconcileAll');
    vi.resetModules();
  });
});
