// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import type { EditorView } from '@tiptap/pm/view';
import type { CloudDocument } from '@shared/types/document.types';

interface CloudRecord {
  id: string;
  userId: string;
  name: string;
  type: 'notebook' | 'query' | 'dashboard';
  content: string;
  connectionId?: string;
  database?: string;
  createdAt: string;
  updatedAt: string;
}

const cloudBackend = new Map<string, CloudRecord>();
let idCounter = 1;
let tick = 1;
let mockUpdateBehavior:
  ((id: string, name: string | undefined, content?: string) => Promise<CloudDocument>) | null =
  null;
let mockCreateBehavior:
  ((name: string, type: string, content: string) => Promise<CloudDocument>) | null = null;

const createDocumentMock = vi.fn(
  async (
    name: string,
    type: string,
    content = '',
    connectionId?: string,
    database?: string,
    requestedId?: string
  ): Promise<CloudDocument> => {
    if (mockCreateBehavior) {
      return mockCreateBehavior(name, type, content);
    }
    const id = requestedId || `doc-${idCounter++}`;
    const now = `2026-11-26T10:00:${String(tick++).padStart(2, '0')}.000Z`;
    const record: CloudRecord = {
      id,
      userId: 'user-1',
      name,
      type: type as CloudRecord['type'],
      content,
      connectionId,
      database,
      createdAt: now,
      updatedAt: now
    };
    cloudBackend.set(id, record);
    return record as unknown as CloudDocument;
  }
);

const updateDocumentMock = vi.fn(
  async (id: string, name: string | undefined, content?: string): Promise<CloudDocument> => {
    if (mockUpdateBehavior) {
      return mockUpdateBehavior(id, name, content);
    }
    const existing = cloudBackend.get(id);
    if (!existing) {
      throw new Error(`Missing document ${id}`);
    }
    const now = `2026-11-26T10:00:${String(tick++).padStart(2, '0')}.000Z`;
    const updated: CloudRecord = {
      ...existing,
      name: name ?? existing.name,
      content: content !== undefined ? content : existing.content,
      updatedAt: now
    };
    cloudBackend.set(id, updated);
    return updated as unknown as CloudDocument;
  }
);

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

vi.mock('@renderer/bridge/api', () => ({
  api: {
    file: { read: vi.fn(req => req) },
    notebook: { save: vi.fn((filePath, content) => ({ __kind: 'saveFile', filePath, content })) },
    sync: {
      loadTabs: vi.fn().mockResolvedValue(null),
      saveTabs: vi.fn().mockResolvedValue(undefined),
      clearTempOutput: vi.fn().mockResolvedValue(undefined),
      listDocuments: vi.fn(() => Promise.resolve([...cloudBackend.values()])),
      createDocument: vi.fn((name, type, content, connectionId, database, id) => ({
        __kind: 'createDocument',
        id,
        name,
        type,
        content,
        connectionId,
        database
      })),
      updateDocument: vi.fn((id, name, content, connectionId, database) => ({
        __kind: 'updateDocument',
        id,
        name,
        content,
        connectionId,
        database
      }))
    }
  },
  invoke: vi.fn(
    async (req: {
      __kind?: string;
      id?: string;
      name?: string;
      type?: string;
      content?: string;
      connectionId?: string;
      database?: string;
    }) => {
      if (req?.__kind === 'createDocument') {
        return createDocumentMock(
          req.name ?? '',
          req.type ?? 'notebook',
          req.content ?? '',
          req.connectionId,
          req.database,
          req.id
        );
      }
      if (req?.__kind === 'updateDocument') {
        return updateDocumentMock(req.id ?? '', req.name, req.content);
      }
      if (Array.isArray(req)) return req;
      return req;
    }
  )
}));

vi.mock('@ext/notebook/renderer/notebookFileApi', () => ({
  notebookFileApi: {
    save: vi.fn().mockResolvedValue(undefined)
  }
}));

import type * as HostFiles from '@host/renderer/files';
vi.mock('@host/renderer/files', async () => {
  const actual = await vi.importActual<typeof HostFiles>('@host/renderer/files');
  return {
    ...actual,
    openExternalUrl: vi.fn().mockResolvedValue(undefined)
  };
});

import { NotebookEditor } from '@ext/notebook/renderer/NotebookEditor';
import { useNotebookInitializer } from '@ext/notebook/renderer/useNotebookInitializer';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';
import {
  cancelNotebookAutosave,
  flushNotebookAutosave
} from '@ext/notebook/renderer/notebookAutosave';
import { createEmptyNotebookV2 } from '@ext/notebook/shared/notebookDocument';
import { activateRendererExtensions } from '@host/renderer/lifecycle';

const { RENDERER_EXTENSIONS } = await import('@ext/registry/rendererPackaged');

const { useDocumentConflictStore } =
  await import('@renderer/components/sync/documentConflict.store');
const { useAuthStore } = await import('@renderer/store/auth.store');
const { useCloudStore } = await import('@renderer/store/cloud.store');
const { useTabsStore } = await import('@renderer/store/tabs.store');
const { renameCloudDocument } = await import('@renderer/utils/documentRename');
activateRendererExtensions(RENDERER_EXTENSIONS);

function Harness({ tabId }: { tabId: string }) {
  useNotebookInitializer(true);
  return <NotebookEditor tabId={tabId} />;
}

function seedCloudDoc(name: string, content: string, id = `doc-${idCounter++}`): CloudDocument {
  const now = `2026-11-26T09:00:${String(tick++).padStart(2, '0')}.000Z`;
  const rec: CloudRecord = {
    id,
    userId: 'user-1',
    name,
    type: 'notebook',
    content,
    createdAt: now,
    updatedAt: now
  };
  cloudBackend.set(id, rec);
  return rec as unknown as CloudDocument;
}

function openCloudNotebookAndSeedStore(doc: CloudDocument): string {
  useCloudStore.setState({
    hasLoaded: true,
    error: null,
    documents: [...cloudBackend.values()] as unknown as CloudDocument[]
  });
  return useTabsStore
    .getState()
    .openCloudDocumentTab(doc.id, doc.name, 'notebook', doc.content ?? '');
}

function getEditorView(bodyEl: HTMLElement): EditorView {
  const editor = (bodyEl as unknown as { editor?: Editor }).editor;
  if (!editor?.view) {
    throw new Error('Mounted TipTap EditorView was not found');
  }
  return editor.view;
}

function insertBodyText(bodyEl: HTMLElement, text: string): void {
  const view = getEditorView(bodyEl);
  for (const ch of text) {
    const { from, to } = view.state.selection;
    let handled = false;
    view.someProp('handleTextInput', fn => {
      if (fn(view, from, to, ch, () => view.state.tr.insertText(ch, from, to))) {
        handled = true;
        return true;
      }
      return false;
    });
    if (!handled) {
      view.dispatch(view.state.tr.insertText(ch, from, to));
    }
  }
}

function dispatchKey(target: HTMLElement, key: string, opts: KeyboardEventInit = {}): void {
  target.dispatchEvent(
    new KeyboardEvent('keydown', {
      key,
      bubbles: true,
      cancelable: true,
      ...opts
    })
  );
}

async function mountInitializedNotebook(doc: CloudDocument): Promise<{
  tabId: string;
  bodyEl: HTMLElement;
  rerender: ReturnType<typeof render>['rerender'];
  unmount: () => void;
}> {
  const tabId = openCloudNotebookAndSeedStore(doc);
  const view = render(<Harness tabId={tabId} />);
  const bodyEl = await screen.findByTestId('notebook-editor-body');
  return { tabId, bodyEl, rerender: view.rerender, unmount: view.unmount };
}

beforeEach(() => {
  cloudBackend.clear();
  idCounter = 1;
  tick = 1;
  mockUpdateBehavior = null;
  mockCreateBehavior = null;
  createDocumentMock.mockClear();
  updateDocumentMock.mockClear();

  for (const tab of useTabsStore.getState().tabs) {
    cancelNotebookAutosave(tab.id);
  }
  useDocumentConflictStore.setState({ notices: [] });
  useAuthStore.setState({ token: 'tok', loading: false });
  useNotebookStore.setState({
    notebooks: {},
    savedHashes: {},
    loadErrors: {},
    saveErrors: {},
    editorStates: {}
  });
  useCloudStore.setState({ documents: [], hasLoaded: false, error: null });
  useTabsStore.setState({ tabs: [], activeTabId: null });

  if (typeof Range !== 'undefined') {
    if (!Range.prototype.getClientRects) {
      Range.prototype.getClientRects = () =>
        ({
          length: 1,
          item: () => new DOMRect(10, 10, 50, 16),
          0: new DOMRect(10, 10, 50, 16),
          [Symbol.iterator]: function* () {
            yield new DOMRect(10, 10, 50, 16);
          }
        }) as unknown as DOMRectList;
    }
    if (!Range.prototype.getBoundingClientRect) {
      Range.prototype.getBoundingClientRect = () => new DOMRect(10, 10, 50, 16);
    }
  }
});

afterEach(() => {
  for (const tab of useTabsStore.getState().tabs) {
    cancelNotebookAutosave(tab.id);
  }
  vi.useRealTimers();
  cleanup();
});

describe('NotebookEditor integration — persistence, close, blur, unmount', () => {
  it('typing persists via debounced autosave with document name as source of truth', async () => {
    const doc = seedCloudDoc(
      'Runbook A',
      JSON.stringify(createEmptyNotebookV2('Stale Internal Title', '2026-11-26T08:00:00.000Z'))
    );
    const { tabId, bodyEl } = await mountInitializedNotebook(doc);

    expect(screen.getByTestId('notebook-content')).toBeDefined();
    expect((screen.getByTestId('notebook-title-input') as HTMLTextAreaElement).value).toBe(
      'Runbook A'
    );
    expect(useNotebookStore.getState().isDirty(tabId)).toBe(false);
    expect(updateDocumentMock).not.toHaveBeenCalled();

    vi.useFakeTimers();
    act(() => {
      insertBodyText(bodyEl, 'typed via integration');
    });
    expect(useNotebookStore.getState().isDirty(tabId)).toBe(true);
    expect(updateDocumentMock).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(900);
    });
    vi.useRealTimers();

    expect(updateDocumentMock).toHaveBeenCalledTimes(1);
    // Its title was not changed here: another window's rename must not be undone.
    expect(updateDocumentMock.mock.calls[0][1]).toBeUndefined();
    expect(String(updateDocumentMock.mock.calls[0][2])).toContain('typed via integration');
    expect(useNotebookStore.getState().isDirty(tabId)).toBe(false);
  });

  it('immediate closeTab persists the very last keystroke before closing', async () => {
    const doc = seedCloudDoc(
      'Quick Close',
      JSON.stringify(createEmptyNotebookV2('Quick Close', '2026-11-26T08:00:00.000Z'))
    );
    const { tabId, bodyEl } = await mountInitializedNotebook(doc);

    act(() => {
      insertBodyText(bodyEl, 'final-keystroke');
    });
    expect(updateDocumentMock).not.toHaveBeenCalled();

    await act(async () => {
      await useTabsStore.getState().closeTab(tabId);
    });

    expect(updateDocumentMock).toHaveBeenCalledTimes(1);
    expect(String(updateDocumentMock.mock.calls[0][2])).toContain('final-keystroke');
    expect(useTabsStore.getState().tabs.some(t => t.id === tabId)).toBe(false);
    expect(useNotebookStore.getState().notebooks[tabId]).toBeUndefined();
  });

  it('blur and unmount each flush pending edits cleanly', async () => {
    const doc = seedCloudDoc(
      'Flush Boundaries',
      JSON.stringify(createEmptyNotebookV2('Flush Boundaries', '2026-11-26T08:00:00.000Z'))
    );
    const { bodyEl, unmount } = await mountInitializedNotebook(doc);

    act(() => {
      insertBodyText(bodyEl, 'edit-before-blur ');
    });
    await act(async () => {
      fireEvent.blur(bodyEl);
    });

    await waitFor(() => {
      expect(updateDocumentMock).toHaveBeenCalledTimes(1);
    });
    expect(String(updateDocumentMock.mock.calls[0][2])).toContain('edit-before-blur');

    act(() => {
      insertBodyText(bodyEl, 'edit-before-unmount');
    });
    unmount();

    await waitFor(() => {
      expect(updateDocumentMock).toHaveBeenCalledTimes(2);
    });
    expect(String(updateDocumentMock.mock.calls[1][2])).toContain('edit-before-unmount');
  });
});

describe('NotebookEditor integration — sync, conflicts, v1 open, undo, errors', () => {
  it('remote replace on clean tab updates page title and tab title without writing back or adding undo', async () => {
    const initialV2 = createEmptyNotebookV2('Before Sync', '2026-11-26T08:00:00.000Z');
    const doc = seedCloudDoc('Before Sync', JSON.stringify(initialV2), 'doc-clean-sync');
    const { tabId, bodyEl } = await mountInitializedNotebook(doc);

    const remoteV2 = {
      ...initialV2,
      title: 'Before Sync',
      doc: {
        type: 'doc' as const,
        content: [
          {
            type: 'paragraph' as const,
            content: [{ type: 'text' as const, text: 'Remote body text' }]
          }
        ]
      },
      updatedAt: '2026-11-26T09:30:00.000Z'
    };
    await act(async () => {
      useCloudStore.setState({
        hasLoaded: true,
        documents: [
          {
            ...doc,
            name: 'After Remote Rename',
            content: JSON.stringify(remoteV2),
            updatedAt: '2026-11-26T09:30:00.000Z'
          }
        ]
      });
    });

    await waitFor(() => {
      expect((screen.getByTestId('notebook-title-input') as HTMLTextAreaElement).value).toBe(
        'After Remote Rename'
      );
    });
    expect(bodyEl.textContent).toContain('Remote body text');
    expect(useTabsStore.getState().tabs.find(t => t.id === tabId)?.title).toBe(
      'After Remote Rename'
    );
    expect(useNotebookStore.getState().isDirty(tabId)).toBe(false);
    expect(updateDocumentMock).not.toHaveBeenCalled();
    expect(createDocumentMock).not.toHaveBeenCalled();

    act(() => {
      bodyEl.focus();
      dispatchKey(bodyEl, 'z', { ctrlKey: true });
    });
    expect(bodyEl.textContent).toContain('Remote body text');
    expect(updateDocumentMock).not.toHaveBeenCalled();
  });

  it('remote change of the old format on dirty tab forks conflict copy whose name is shown when opened', async () => {
    const initial = createEmptyNotebookV2('Design Doc', '2026-11-26T08:00:00.000Z');
    const doc = seedCloudDoc('Design Doc', JSON.stringify(initial), 'doc-conflict-src');
    const { tabId, bodyEl } = await mountInitializedNotebook(doc);

    act(() => {
      insertBodyText(bodyEl, 'local unsaved work');
    });
    expect(useNotebookStore.getState().isDirty(tabId)).toBe(true);

    // Written by an old release: a notebook of that format cannot be merged.
    const remote = {
      version: 1,
      metadata: { title: 'Design Doc', createdAt: '2026-11-26T08:00:00.000Z' },
      cells: [{ id: 'c1', type: 'markdown', source: 'remote winning copy' }]
    };
    await act(async () => {
      useCloudStore.setState({
        hasLoaded: true,
        documents: [
          {
            ...doc,
            name: 'Design Doc',
            content: JSON.stringify(remote),
            updatedAt: '2026-11-26T09:45:00.000Z'
          }
        ]
      });
    });

    await waitFor(() => {
      expect(createDocumentMock).toHaveBeenCalledTimes(1);
    });
    expect(bodyEl.textContent).toContain('remote winning copy');
    expect(useNotebookStore.getState().isDirty(tabId)).toBe(false);

    const forkedName = String(createDocumentMock.mock.calls[0][0]);
    const forkedContent = String(createDocumentMock.mock.calls[0][2]);
    expect(forkedName).toContain('(conflict ');
    expect(forkedContent).toContain('local unsaved work');

    // Open the conflict copy document and confirm its "(conflict ...)" name renders as page title
    const forkedDoc = useCloudStore.getState().documents.find(d => d.name === forkedName)!;
    const conflictTabId = useTabsStore
      .getState()
      .openCloudDocumentTab(forkedDoc.id, forkedDoc.name, 'notebook', forkedDoc.content ?? '');

    await waitFor(() => {
      expect(useNotebookStore.getState().notebooks[conflictTabId]?.title).toBe(forkedName);
    });
  });

  it('load error never writes on mount, visibilitychange, or unmount', async () => {
    const corrupt = seedCloudDoc('Corrupt Doc', '{"cells": "invalid"}', 'doc-corrupt');
    const tabId = openCloudNotebookAndSeedStore(corrupt);
    const { unmount } = render(<Harness tabId={tabId} />);

    expect(await screen.findByTestId('notebook-load-error')).toBeDefined();
    expect(screen.queryByTestId('notebook-editor-body')).toBeNull();

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    unmount();

    await flushNotebookAutosave(tabId);
    expect(updateDocumentMock).not.toHaveBeenCalled();
    expect(createDocumentMock).not.toHaveBeenCalled();
  });

  it('opening an old v1 notebook with metadata.title="Untitled Notebook" writes nothing until first real edit', async () => {
    const v1Payload = JSON.stringify({
      version: 1,
      metadata: { title: 'Untitled Notebook', createdAt: '2025-05-01T00:00:00.000Z' },
      cells: [
        {
          id: 'c1',
          type: 'markdown',
          source: [
            '# Runbook',
            '',
            '- [ ] Check queue depth',
            '  - [x] Verify workers',
            '',
            '| Service | Status |',
            '| --- | --- |',
            '| api | ok |'
          ].join('\n')
        },
        { id: 'c2', type: 'query', source: 'SELECT count(*) FROM jobs;' }
      ]
    });
    const v1Doc = seedCloudDoc('Legacy Runbook', v1Payload, 'doc-v1-legacy');
    const { tabId, bodyEl } = await mountInitializedNotebook(v1Doc);

    expect((screen.getByTestId('notebook-title-input') as HTMLTextAreaElement).value).toBe(
      'Legacy Runbook'
    );
    expect(bodyEl.textContent).toContain('SELECT count(*) FROM jobs;');

    // Wait past debounce window to ensure TipTap's initial normalization triggers zero writes.
    vi.useFakeTimers();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
    });
    vi.useRealTimers();

    expect(useNotebookStore.getState().isDirty(tabId)).toBe(false);
    expect(updateDocumentMock).not.toHaveBeenCalled();
    expect(createDocumentMock).not.toHaveBeenCalled();

    // First real edit triggers save with v2 payload and cloudDoc.name preserved
    act(() => {
      insertBodyText(bodyEl, 'first-real-edit');
    });
    expect(useNotebookStore.getState().isDirty(tabId)).toBe(true);
    await act(async () => {
      await flushNotebookAutosave(tabId);
    });
    expect(updateDocumentMock).toHaveBeenCalledTimes(1);
    expect(updateDocumentMock.mock.calls[0][1]).toBe('Legacy Runbook');
    expect(String(updateDocumentMock.mock.calls[0][2])).toContain('"version":2');
    expect(String(updateDocumentMock.mock.calls[0][2])).toContain('first-real-edit');
  });
});

describe('NotebookEditor integration — hot eviction undo, save errors, rename races', () => {
  it('preserves Undo across hot-tab eviction (unmount and remount)', async () => {
    const initial = createEmptyNotebookV2('Undo Note', '2026-11-26T08:00:00.000Z');
    const doc = seedCloudDoc('Undo Note', JSON.stringify(initial), 'doc-undo');
    const { tabId, bodyEl, unmount } = await mountInitializedNotebook(doc);

    // Separate typing steps beyond ProseMirror history's 500ms group window so Ctrl+Z undoes only step-two.
    const realNow = Date.now;
    let fakeTime = realNow();
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => fakeTime);
    try {
      act(() => {
        insertBodyText(bodyEl, 'step-one ');
      });
      fakeTime += 1000;
      act(() => {
        insertBodyText(bodyEl, 'step-two');
      });
    } finally {
      nowSpy.mockRestore();
    }
    expect(bodyEl.textContent).toContain('step-one step-two');

    // Evict from hot cache (unmount component while tab stays in useTabsStore)
    unmount();
    await waitFor(() => {
      expect(useNotebookStore.getState().editorStates[tabId]).toBeDefined();
    });

    // Re-open evicted tab and press Ctrl+Z
    render(<Harness tabId={tabId} />);
    const remountedBody = await screen.findByTestId('notebook-editor-body');
    act(() => {
      remountedBody.focus();
      dispatchKey(remountedBody, 'z', { ctrlKey: true });
    });

    await waitFor(() => {
      expect(remountedBody.textContent).not.toContain('step-two');
    });
    expect(remountedBody.textContent).toContain('step-one');
  });

  it('save failure shows quiet Not saved status with Retry and no unhandled rejection on blur/unmount', async () => {
    const initial = createEmptyNotebookV2('Retry Note', '2026-11-26T08:00:00.000Z');
    const doc = seedCloudDoc('Retry Note', JSON.stringify(initial), 'doc-retry');
    const { tabId, bodyEl } = await mountInitializedNotebook(doc);

    mockUpdateBehavior = async () => {
      throw new Error('Disk quota exceeded');
    };

    act(() => {
      insertBodyText(bodyEl, 'important note');
    });
    await act(async () => {
      fireEvent.blur(bodyEl);
    });

    const errorBanner = await screen.findByTestId('notebook-save-error');
    expect(errorBanner.textContent).toContain('Not saved');
    expect(errorBanner.textContent).toContain('Disk quota exceeded');
    expect(useNotebookStore.getState().isDirty(tabId)).toBe(true);

    // Fix backend and click Retry
    mockUpdateBehavior = null;
    fireEvent.click(screen.getByTestId('notebook-save-retry'));

    await waitFor(() => {
      expect(screen.queryByTestId('notebook-save-error')).toBeNull();
    });
    expect(useNotebookStore.getState().isDirty(tabId)).toBe(false);
    expect(cloudBackend.get('doc-retry')?.content).toContain('important note');
  });

  it('in-flight body autosave never reverts a concurrent sidebar rename', async () => {
    const initial = createEmptyNotebookV2('Start Name', '2026-11-26T08:00:00.000Z');
    const doc = seedCloudDoc('Start Name', JSON.stringify(initial), 'doc-race');
    const { tabId, bodyEl } = await mountInitializedNotebook(doc);

    act(() => {
      insertBodyText(bodyEl, 'race body edit');
    });

    let releaseFirstFlush!: (val: CloudDocument) => void;
    let calls = 0;
    mockUpdateBehavior = (id, name, content) => {
      calls++;
      if (calls === 1) {
        return new Promise<CloudDocument>(resolve => {
          releaseFirstFlush = resolve;
        });
      }
      const prev = cloudBackend.get(id)!;
      const updated = {
        ...prev,
        name: name ?? prev.name,
        content: content ?? prev.content,
        updatedAt: `2026-11-26T10:00:${String(tick++).padStart(2, '0')}.000Z`
      };
      cloudBackend.set(id, updated);
      return Promise.resolve(updated as unknown as CloudDocument);
    };

    const flushPromise = flushNotebookAutosave(tabId);
    expect(updateDocumentMock).toHaveBeenCalledTimes(1);

    // Rename happens while first body flush is still in flight
    await act(async () => {
      await renameCloudDocument('doc-race', 'End Name');
    });

    expect((screen.getByTestId('notebook-title-input') as HTMLTextAreaElement).value).toBe(
      'End Name'
    );

    // First flush resolves with the older name it carried before rename
    await act(async () => {
      releaseFirstFlush({
        ...doc,
        name: 'Start Name',
        content: String(updateDocumentMock.mock.calls[0][2]),
        updatedAt: '2026-11-26T10:00:50.000Z'
      });
      await flushPromise;
    });

    await waitFor(() => {
      expect(cloudBackend.get('doc-race')?.name).toBe('End Name');
    });
    expect((screen.getByTestId('notebook-title-input') as HTMLTextAreaElement).value).toBe(
      'End Name'
    );
    expect(cloudBackend.get('doc-race')?.content).toContain('race body edit');
    expect(createDocumentMock).not.toHaveBeenCalled();
  });

  it('B-2: renaming an open clean or dirty notebook updates stored JSON title without false conflict copies or lost edits', async () => {
    const initial = createEmptyNotebookV2('Original Title', '2026-11-26T08:00:00.000Z');
    const doc = seedCloudDoc('Original Title', JSON.stringify(initial), 'doc-b2');
    const { tabId, bodyEl } = await mountInitializedNotebook(doc);

    mockUpdateBehavior = async (id, name, content) => {
      const prev = cloudBackend.get(id)!;
      let nextContent = content ?? prev.content;
      if (content === undefined && name !== undefined) {
        const parsed = JSON.parse(prev.content) as Record<string, unknown>;
        nextContent = JSON.stringify({ ...parsed, title: name });
      }
      const updated = {
        ...prev,
        name: name ?? prev.name,
        content: nextContent,
        updatedAt: `2026-11-26T10:00:${String(tick++).padStart(2, '0')}.000Z`
      };
      cloudBackend.set(id, updated);
      return updated as unknown as CloudDocument;
    };

    // Clean rename updates stored JSON title without dirtying or triggering autosave
    await act(async () => {
      await renameCloudDocument('doc-b2', 'Clean Renamed');
    });
    expect(useNotebookStore.getState().isDirty(tabId)).toBe(false);
    expect(JSON.parse(cloudBackend.get('doc-b2')!.content).title).toBe('Clean Renamed');
    expect(updateDocumentMock).toHaveBeenCalledTimes(1);

    // Dirty mid-debounce rename keeps unsaved edit, creates no conflict copy, and converges both
    act(() => {
      insertBodyText(bodyEl, 'unsaved mid-debounce edit');
    });
    expect(useNotebookStore.getState().isDirty(tabId)).toBe(true);

    await act(async () => {
      await renameCloudDocument('doc-b2', 'Dirty Renamed');
    });

    expect(createDocumentMock).not.toHaveBeenCalled();
    expect((screen.getByTestId('notebook-title-input') as HTMLTextAreaElement).value).toBe(
      'Dirty Renamed'
    );
    expect(bodyEl.textContent).toContain('unsaved mid-debounce edit');
    expect(useNotebookStore.getState().isDirty(tabId)).toBe(true);

    await act(async () => {
      await flushNotebookAutosave(tabId);
    });
    expect(useNotebookStore.getState().isDirty(tabId)).toBe(false);
    expect(cloudBackend.get('doc-b2')?.name).toBe('Dirty Renamed');
    expect(JSON.parse(cloudBackend.get('doc-b2')!.content).title).toBe('Dirty Renamed');
    expect(cloudBackend.get('doc-b2')?.content).toContain('unsaved mid-debounce edit');
  });

  it('opening v1 (query-ending) or v2 (codeBlock/table-ending) never mutates or saves on automatic editor transactions, while clicking below and undo/redo still save', async () => {
    const v1EndQuery = JSON.stringify({
      version: 1,
      metadata: { title: 'V1 Query End', createdAt: '2026-11-26T08:00:00.000Z' },
      cells: [{ id: 'c1', type: 'query', source: 'SELECT 1;' }]
    });
    const v2EndCode = JSON.stringify({
      version: 2,
      title: 'V2 Code End',
      doc: {
        type: 'doc',
        content: [
          {
            type: 'codeBlock',
            attrs: { language: 'sql' },
            content: [{ type: 'text', text: 'SELECT 2;' }]
          }
        ]
      },
      createdAt: '2026-11-26T08:00:00.000Z',
      updatedAt: '2026-11-26T08:00:00.000Z'
    });

    for (const [name, raw] of [
      ['V1 Query End', v1EndQuery],
      ['V2 Code End', v2EndCode]
    ] as const) {
      const doc = seedCloudDoc(name, raw);
      const { tabId, bodyEl, unmount } = await mountInitializedNotebook(doc);
      const view = getEditorView(bodyEl);

      // Dispatch a non-doc-changing transaction (like DragHandle lockDragHandle / selection focus)
      // that causes TipTap's TrailingNode or other automatic plugins to run appendTransaction.
      vi.useFakeTimers();
      try {
        act(() => {
          bodyEl.focus();
          view.dispatch(view.state.tr.setMeta('lockDragHandle', false));
        });

        await act(async () => {
          await vi.advanceTimersByTimeAsync(950);
        });
      } finally {
        vi.useRealTimers();
      }

      expect(useNotebookStore.getState().isDirty(tabId), name).toBe(false);
      expect(useNotebookStore.getState().notebooks[tabId]?.doc.content).toHaveLength(1);
      expect(updateDocumentMock, name).not.toHaveBeenCalled();
      expect(createDocumentMock, name).not.toHaveBeenCalled();
      unmount();
    }

    // Clicking below a final codeBlock inserts a paragraph and typing + undo/redo saves.
    const v2TableOrCode = seedCloudDoc('Editable Code End', v2EndCode);
    const { tabId, bodyEl } = await mountInitializedNotebook(v2TableOrCode);
    const view = getEditorView(bodyEl);
    const preEl = bodyEl.querySelector('pre') as HTMLElement;
    vi.spyOn(preEl, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 400, 40));

    act(() => {
      fireEvent.mouseDown(bodyEl, { button: 0, clientX: 50, clientY: 120 });
    });
    expect(view.state.doc.lastChild?.type.name).toBe('paragraph');

    act(() => {
      insertBodyText(bodyEl, 'below code');
    });
    expect(bodyEl.textContent).toContain('below code');
    await act(async () => {
      await flushNotebookAutosave(tabId);
    });
    expect(updateDocumentMock).toHaveBeenCalledTimes(1);
    expect(String(updateDocumentMock.mock.calls[0][2])).toContain('below code');

    // Undo back and redo forth must each save.
    act(() => {
      bodyEl.focus();
      dispatchKey(bodyEl, 'z', { ctrlKey: true });
    });
    expect(bodyEl.textContent).not.toContain('below code');
    await act(async () => {
      await flushNotebookAutosave(tabId);
    });
    expect(updateDocumentMock).toHaveBeenCalledTimes(2);
    expect(String(updateDocumentMock.mock.calls[1][2])).not.toContain('below code');

    act(() => {
      dispatchKey(bodyEl, 'z', { ctrlKey: true, shiftKey: true });
    });
    expect(bodyEl.textContent).toContain('below code');
    await act(async () => {
      await flushNotebookAutosave(tabId);
    });
    expect(updateDocumentMock).toHaveBeenCalledTimes(3);
    expect(String(updateDocumentMock.mock.calls[2][2])).toContain('below code');
  });

  it('keeps the original document id when re-creating a deleted-on-server dirty child tab so parent pageBlocks survive', async () => {
    const childInitial = createEmptyNotebookV2('Child Page', '2026-11-26T08:00:00.000Z');
    const childDoc = seedCloudDoc('Child Page', JSON.stringify(childInitial), 'child-keep-uuid');
    const { tabId, bodyEl } = await mountInitializedNotebook(childDoc);

    // Sign in so reconcileMissingCloudTab runs when child disappears from cloudStore.
    useAuthStore.setState({
      token: 'tok',
      user: { id: 'user-1', username: 'alice', email: null, avatarUrl: null },
      loading: false
    });

    act(() => {
      insertBodyText(bodyEl, 'unsaved child work');
    });
    expect(useNotebookStore.getState().isDirty(tabId)).toBe(true);

    // Simulate child deleted on server / missing in cloud list.
    cloudBackend.delete('child-keep-uuid');
    act(() => {
      useCloudStore.setState(s => ({
        documents: s.documents.filter(d => d.id !== 'child-keep-uuid'),
        hasLoaded: true
      }));
    });

    await waitFor(() => {
      expect(createDocumentMock).toHaveBeenCalledTimes(1);
    });
    expect(createDocumentMock.mock.calls[0][5]).toBe('child-keep-uuid');
    expect(useTabsStore.getState().tabs.find(t => t.id === tabId)?.cloudDocumentId).toBe(
      'child-keep-uuid'
    );
    expect(cloudBackend.get('child-keep-uuid')?.content).toContain('unsaved child work');
  });
});
