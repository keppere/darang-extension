// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import type { CloudDocument } from '@shared/types/document.types';
import type {
  DocumentFlusher,
  HostDocumentTab,
  UpdateCloudDocumentInput
} from '@host/renderer/cloudDocuments';
import { createEmptyScene, type WhiteboardScene } from '@ext/whiteboard/shared/format';
import { serializeScene } from '@ext/whiteboard/shared/parse';

const updateDocumentMock = vi.fn();
const isSwitchingWorkspaceMock = vi.fn(() => false);
const createDocumentMock = vi.fn();
const listDocumentsMock = vi.fn();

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

vi.mock('@host/renderer/files', () => ({
  showSaveFileDialog: vi.fn(),
  writeLocalFile: vi.fn()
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
    loadCloudDocuments: async () => {
      await listDocumentsMock();
    },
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

let latestActivityCb:
  ((activity: { isGestureActive: boolean; isEditingText: boolean }) => void) | undefined;

vi.mock('@ext/whiteboard/renderer/ui/Whiteboard', () => ({
  Whiteboard: ({
    session,
    mode,
    fitInitialViewport,
    onInteractionActivityChange,
    moreMenuItems
  }: {
    session: { getElements: () => unknown[] };
    mode: string;
    fitInitialViewport?: boolean;
    onInteractionActivityChange?: (activity: {
      isGestureActive: boolean;
      isEditingText: boolean;
    }) => void;
    moreMenuItems?: Array<{ label?: string; onClick?: () => void }>;
  }) => {
    latestActivityCb = onInteractionActivityChange;
    return (
      <div
        data-testid="whiteboard"
        data-mode={mode}
        data-element-count={session.getElements().length}
        data-fit-initial-viewport={String(Boolean(fitInitialViewport))}
      >
        <div data-testid="whiteboard-canvas-area" tabIndex={0} />
        {moreMenuItems?.map((item, idx) => (
          <button
            key={idx}
            type="button"
            data-testid={`mock-more-item-${idx}`}
            onClick={() => item.onClick?.()}
          >
            {item.label}
          </button>
        ))}
      </div>
    );
  }
}));

const { WhiteboardTab } = await import('./WhiteboardTab');
const { isWhiteboardGestureActive, isWhiteboardTextEditing } =
  await import('./whiteboardEditorBridge');
const { useWhiteboardStore } = await import('@ext/whiteboard/renderer/whiteboard.store');
const { getManagedWhiteboard, releaseWhiteboardSession } =
  await import('./whiteboardSessionRegistry');

const sampleScene: WhiteboardScene = {
  ...createEmptyScene(),
  elements: [
    {
      id: 'el-1',
      type: 'rectangle',
      x: 0,
      y: 0,
      width: 100,
      height: 60,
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
};

const wbTab = (id = 'wb-ui-1', docId = 'doc-wb-ui'): HostDocumentTab => ({
  id,
  title: 'Diagram UI',
  connectionId: '',
  extension: { kind: 'whiteboard', payload: { docId } },
  cloudDocumentId: docId
});

describe('WhiteboardTab', () => {
  beforeEach(() => {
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
    releaseWhiteboardSession('wb-ui-1');
    cleanup();
  });

  it('preserves external session & undo history across unmount and remount (hot-tab eviction)', async () => {
    const doc = {
      id: 'doc-wb-ui',
      userId: 'u1',
      name: 'Diagram UI',
      type: 'whiteboard' as const,
      content: serializeScene(createEmptyScene()),
      createdAt: '2026-11-27T00:00:00.000Z',
      updatedAt: '2026-11-27T00:00:00.000Z'
    };
    const tab = wbTab();
    mockHostStore.setState({ documents: [doc], hasLoaded: true, tabs: [tab] });

    const { unmount } = render(
      <StrictMode>
        <WhiteboardTab tab={tab} isActive />
      </StrictMode>
    );

    await vi.waitFor(() => expect(screen.getByTestId('whiteboard-tab')).toBeTruthy());

    const managed = getManagedWhiteboard(tab.id)!;
    act(() => {
      managed.session.commit(() => sampleScene);
    });
    expect(managed.session.canUndo()).toBe(true);
    expect(screen.getByTestId('whiteboard').getAttribute('data-element-count')).toBe('1');

    // Passes fitInitialViewport=true on first open without stored viewport, and bridges activity callback
    expect(screen.getByTestId('whiteboard').getAttribute('data-fit-initial-viewport')).toBe('true');
    const endedListener = vi.fn();
    window.addEventListener('whiteboard:interaction-ended', endedListener);
    latestActivityCb?.({ isGestureActive: true, isEditingText: false });
    expect(isWhiteboardGestureActive(tab.id)).toBe(true);
    expect(isWhiteboardTextEditing(tab.id)).toBe(false);
    latestActivityCb?.({ isGestureActive: false, isEditingText: true });
    expect(isWhiteboardGestureActive(tab.id)).toBe(false);
    expect(isWhiteboardTextEditing(tab.id)).toBe(true);
    latestActivityCb?.({ isGestureActive: false, isEditingText: false });
    expect(isWhiteboardGestureActive(tab.id)).toBe(false);
    expect(isWhiteboardTextEditing(tab.id)).toBe(false);
    expect(endedListener).toHaveBeenCalledTimes(1);
    window.removeEventListener('whiteboard:interaction-ended', endedListener);

    // Simulate LRU eviction unmount (does NOT release host-owned session)
    unmount();
    expect(getManagedWhiteboard(tab.id)).toBe(managed);
    expect(managed.session.canUndo()).toBe(true);

    // Stored viewport after pan/zoom skips fitInitialViewport on remount
    managed.session.setViewport({ scrollX: -50, scrollY: 20, zoom: 1.25 });
    render(<WhiteboardTab tab={tab} isActive />);
    await vi.waitFor(() => expect(screen.getByTestId('whiteboard')).toBeTruthy());
    expect(screen.getByTestId('whiteboard').getAttribute('data-element-count')).toBe('1');
    expect(screen.getByTestId('whiteboard').getAttribute('data-fit-initial-viewport')).toBe(
      'false'
    );
    expect(getManagedWhiteboard(tab.id)?.session.canUndo()).toBe(true);
  });

  it('surfaces load error + Retry and save error + Retry without clearing content', async () => {
    const doc = {
      id: 'doc-wb-ui',
      userId: 'u1',
      name: 'Diagram UI',
      type: 'whiteboard' as const,
      content: '{corrupt',
      createdAt: '2026-11-27T00:00:00.000Z',
      updatedAt: '2026-11-27T00:00:00.000Z'
    };
    const tab = wbTab();
    mockHostStore.setState({ documents: [doc], hasLoaded: true, tabs: [tab] });

    render(<WhiteboardTab tab={tab} isActive />);
    await vi.waitFor(() => expect(screen.getByTestId('whiteboard-load-error')).toBeTruthy());

    // Repair cloud document and click Retry -> loads cleanly
    mockHostStore.setState({
      documents: [{ ...doc, content: serializeScene(sampleScene) }]
    });
    fireEvent.click(screen.getByTestId('whiteboard-retry-load-btn'));
    await vi.waitFor(() => expect(screen.getByTestId('whiteboard-tab')).toBeTruthy());

    // Simulate failed save -> inline Retry button saves
    const { saveWhiteboardForUserAction } =
      await import('@ext/whiteboard/renderer/whiteboardAutosave');
    updateDocumentMock.mockRejectedValueOnce(new Error('IO error'));
    await expect(saveWhiteboardForUserAction(tab.id)).rejects.toThrow('IO error');
    await vi.waitFor(() => {
      expect(screen.getByTestId('whiteboard-save-error').textContent).toContain('IO error');
    });

    updateDocumentMock.mockResolvedValueOnce({ ...doc, updatedAt: '2026-11-27T01:00:00.000Z' });
    fireEvent.click(screen.getByTestId('whiteboard-retry-save-btn'));
    await vi.waitFor(() => {
      expect(screen.queryByTestId('whiteboard-save-error')).toBeNull();
    });
  });

  it('renders without header bar or Edit/View toggle, shows floating status chips, and passes Export PNG in moreMenuItems (even read-only)', async () => {
    const doc = {
      id: 'doc-wb-ui',
      userId: 'u1',
      name: 'Diagram UI',
      type: 'whiteboard' as const,
      content: JSON.stringify({ type: 'darang-whiteboard', version: 42, elements: [] }),
      createdAt: '2026-11-27T00:00:00.000Z',
      updatedAt: '2026-11-27T00:00:00.000Z'
    };
    const tab = wbTab();
    mockHostStore.setState({ documents: [doc], hasLoaded: true, tabs: [tab] });

    render(<WhiteboardTab tab={tab} isActive />);
    await vi.waitFor(() => expect(screen.getByTestId('whiteboard-readonly-banner')).toBeTruthy());

    // No header bar and no Edit/View toggle
    expect(document.querySelector('[data-whiteboard-header-tab-id]')).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('radio', { name: 'View' })).toBeNull();

    // Floating status chips in a pointer-events-none wrapper
    const readonlyPill = screen.getByTestId('whiteboard-readonly-pill');
    expect(readonlyPill.className).toContain('pointer-events-auto');
    expect(readonlyPill.parentElement?.className).toContain('pointer-events-none');

    act(() => {
      useWhiteboardStore.getState().setSaving(tab.id, true);
    });
    expect(screen.getByText('Saving…')).toBeTruthy();

    act(() => {
      useWhiteboardStore.getState().setDirtyState(tab.id, {
        dirty: true,
        dirtyRevision: 1,
        byteLength: 1_200_000
      });
    });
    expect(screen.getByTestId('whiteboard-size-warning-badge')).toBeTruthy();

    act(() => {
      useWhiteboardStore.getState().setDirtyState(tab.id, {
        dirty: true,
        dirtyRevision: 2,
        byteLength: 1_900_000
      });
    });
    expect(screen.getByTestId('whiteboard-sync-blocked-badge')).toBeTruthy();

    // Export PNG menu item opens export dialog even on a read-only board
    const exportItem = screen.getByTestId('mock-more-item-0');
    expect(exportItem.textContent).toBe('Export PNG');
    fireEvent.click(exportItem);
    expect(screen.getByText('Export Whiteboard as PNG')).toBeTruthy();
  });

  it('ignores whiteboard:edit-action undo/redo on read-only boards and forces view mode under loadError', async () => {
    const doc = {
      id: 'doc-wb-ui',
      userId: 'u1',
      name: 'Diagram UI',
      type: 'whiteboard' as const,
      content: serializeScene(sampleScene),
      createdAt: '2026-11-27T00:00:00.000Z',
      updatedAt: '2026-11-27T00:00:00.000Z'
    };
    const tab = wbTab();
    mockHostStore.setState({ documents: [doc], hasLoaded: true, tabs: [tab] });

    render(<WhiteboardTab tab={tab} isActive />);
    await vi.waitFor(() => expect(screen.getByTestId('whiteboard')).toBeTruthy());
    expect(screen.getByTestId('whiteboard').getAttribute('data-mode')).toBe('edit');

    const managed = getManagedWhiteboard(tab.id)!;
    // Build an undo entry, then mark read-only (as newer format versions do) -> edit-action undo ignored.
    act(() => {
      managed.session.commit(() => createEmptyScene());
      useWhiteboardStore.getState().markLoaded(tab.id, {
        cloudDocumentId: doc.id,
        savedContent: doc.content,
        byteLength: doc.content.length,
        readOnly: true,
        readOnlyVersion: 99
      });
    });
    expect(managed.session.canUndo()).toBe(true);
    expect(screen.getByTestId('whiteboard').getAttribute('data-mode')).toBe('view');
    const revBefore = managed.session.getSceneRevision();

    act(() => {
      window.dispatchEvent(
        new CustomEvent('whiteboard:edit-action', { detail: { action: 'undo' } })
      );
    });
    expect(managed.session.getSceneRevision()).toBe(revBefore);

    // Clear readOnly, then simulate post-load loadError -> whiteboard must drop to view mode.
    act(() => {
      useWhiteboardStore.getState().markLoaded(tab.id, {
        cloudDocumentId: doc.id,
        savedContent: doc.content,
        byteLength: doc.content.length,
        readOnly: false
      });
    });
    expect(screen.getByTestId('whiteboard').getAttribute('data-mode')).toBe('edit');

    act(() => {
      useWhiteboardStore.getState().setLoadError(tab.id, 'Deleted remotely');
    });
    expect(screen.getByTestId('whiteboard-load-error-banner')).toBeTruthy();
    expect(screen.getByTestId('whiteboard').getAttribute('data-mode')).toBe('view');
  });

  it('does not eagerly call loadDocuments before cloudHasLoaded on mount', async () => {
    const tab = wbTab();
    mockHostStore.setState({ documents: [], hasLoaded: false, error: null, tabs: [tab] });

    render(<WhiteboardTab tab={tab} isActive />);
    await Promise.resolve();
    expect(listDocumentsMock).not.toHaveBeenCalled();
    expect(useWhiteboardStore.getState().entries[tab.id]?.loadError).toBeUndefined();
  });
});
