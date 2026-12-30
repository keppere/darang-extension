// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';
import type { CloudDocument } from '@shared/types/document.types';
import { activateRendererExtensions } from '@host/renderer/lifecycle';

const { RENDERER_EXTENSIONS } = await import('@ext/registry/rendererPackaged');
const { useAuthStore } = await import('@renderer/store/auth.store');
const { useCloudStore } = await import('@renderer/store/cloud.store');
const { useTabsStore } = await import('@renderer/store/tabs.store');
type EditorTab = ReturnType<typeof useTabsStore.getState>['tabs'][number];
activateRendererExtensions(RENDERER_EXTENSIONS);

const readFileMock = vi.fn();
const createDocumentMock = vi.fn();
const updateDocumentMock = vi.fn();

vi.mock('@renderer/bridge/api', () => ({
  api: {
    file: { read: vi.fn(opts => opts) },
    sync: {
      loadTabs: vi.fn().mockResolvedValue(null),
      clearTempOutput: vi.fn(),
      createDocument: vi.fn((name, type, content, connectionId, database, id) => ({
        __kind: 'createDocument',
        id,
        name,
        type,
        content,
        connectionId,
        database
      })),
      updateDocument: vi.fn((...args) => ({ __kind: 'updateDocument', args }))
    }
  },
  invoke: vi.fn(
    (
      req:
        | {
            filePath?: string;
            __kind?: string;
            id?: string;
            name?: string;
            type?: string;
            content?: string;
            connectionId?: string;
            database?: string;
            args?: unknown[];
          }
        | undefined
    ) => {
      if (req?.filePath !== undefined) return readFileMock(req);
      if (req?.__kind === 'createDocument') {
        return createDocumentMock(
          req.name,
          req.type,
          req.content,
          req.connectionId,
          req.database,
          req.id
        );
      }
      if (req?.__kind === 'updateDocument') {
        return updateDocumentMock(...(req.args ?? []));
      }
      return Promise.resolve();
    }
  )
}));

const { useNotebookInitializer } = await import('./useNotebookInitializer');
const { useDocumentConflictStore } =
  await import('@renderer/components/sync/documentConflict.store');
const { scheduleNotebookAutosave, cancelNotebookAutosave, flushNotebookAutosave } =
  await import('@ext/notebook/renderer/notebookAutosave');

function Probe({ authInitialized = true }: { authInitialized?: boolean }) {
  useNotebookInitializer(authInitialized);
  return null;
}

const settle = () =>
  act(async () => {
    await new Promise(r => setTimeout(r, 20));
  });

const fileTab = (id = 'tab-1', filePath = '/tmp/a.dnb'): EditorTab =>
  ({
    id,
    title: 'Notebook',
    extension: { kind: 'notebook', payload: { filePath } },
    filePath
  }) as EditorTab;
const cloudTab = (id = 'tab-c', cloudDocumentId = 'doc-1'): EditorTab =>
  ({
    id,
    title: 'Cloud Notebook',
    extension: { kind: 'notebook', payload: { docId: cloudDocumentId } },
    cloudDocumentId
  }) as EditorTab;
const cloudDoc = (content: string | null, id = 'doc-1') =>
  ({ id, name: 'Cloud Notebook', type: 'notebook', content }) as unknown as CloudDocument;

const state = () => useNotebookStore.getState();

beforeEach(() => {
  readFileMock.mockReset();
  createDocumentMock.mockReset();
  updateDocumentMock.mockReset();
  cancelNotebookAutosave('tab-c');
  cancelNotebookAutosave('tab-dirty');
  useDocumentConflictStore.setState({ notices: [] });
  useAuthStore.setState({ token: 'mock-token', loading: false });
  useNotebookStore.setState({ notebooks: {}, savedHashes: {}, loadErrors: {}, editorStates: {} });
  useCloudStore.setState({ documents: [], hasLoaded: false, error: null });
  useTabsStore.setState({ tabs: [], activeTabId: null });
});

afterEach(cleanup);

describe('useNotebookInitializer', () => {
  it('a file read that rejects is a load error, never an empty notebook', async () => {
    useTabsStore.setState({ tabs: [fileTab()], activeTabId: 'tab-1' });
    readFileMock.mockRejectedValueOnce(new Error('ENOENT: no such file or directory'));

    render(<Probe />);
    await settle();

    expect(state().notebooks['tab-1']).toBeUndefined();
    expect(state().loadErrors['tab-1']).toBe('ENOENT: no such file or directory');
  });

  it('unreadable file contents are load errors; {"cells":[]} loads clean', async () => {
    const invalid = [
      ['not json', 'The file is not valid JSON'],
      ['null', 'The notebook file is not a valid notebook object'],
      ['', 'The file is not valid JSON'],
      ['{}', 'The notebook file has no cell list'],
      ['{"cells":"x"}', 'The notebook file has no cell list'],
      ['{"cells":[null]}', 'The notebook file contains an invalid cell entry']
    ] as const;
    for (const [content, error] of invalid) {
      useNotebookStore.setState({ notebooks: {}, savedHashes: {}, loadErrors: {} });
      useTabsStore.setState({ tabs: [fileTab('t-bad')], activeTabId: 't-bad' });
      readFileMock.mockResolvedValueOnce(content);
      const { unmount } = render(<Probe />);
      await vi.waitFor(() => {
        expect(state().loadErrors['t-bad']).toBe(error);
      });
      expect(state().notebooks['t-bad']).toBeUndefined();
      unmount();
    }

    useTabsStore.setState({ tabs: [fileTab('t-ok')], activeTabId: 't-ok' });
    readFileMock.mockResolvedValueOnce('{"cells":[]}');
    render(<Probe />);
    await vi.waitFor(() => {
      expect(state().notebooks['t-ok']).toBeDefined();
    });
    expect(state().notebooks['t-ok'].doc).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph' }]
    });
    expect(state().isDirty('t-ok')).toBe(false);
    expect(state().loadErrors['t-ok']).toBeUndefined();
  });

  it('cloud: pending until the document list loads, then loads; a missing document is a load error', async () => {
    useTabsStore.setState({ tabs: [cloudTab()], activeTabId: 'tab-c' });

    render(<Probe />);
    await settle();
    // The list has not loaded: no blank notebook is made in the meantime.
    expect(state().notebooks['tab-c']).toBeUndefined();
    expect(state().loadErrors['tab-c']).toBeUndefined();

    await act(async () => {
      useCloudStore.setState({ hasLoaded: true, documents: [cloudDoc('{"cells":[]}')] });
    });
    await settle();
    expect(state().notebooks['tab-c']).toBeDefined();
    expect(state().loadErrors['tab-c']).toBeUndefined();

    cleanup();
    useNotebookStore.setState({ notebooks: {}, savedHashes: {}, loadErrors: {} });
    useCloudStore.setState({ hasLoaded: true, documents: [], error: null });
    render(<Probe />);
    await settle();
    expect(state().notebooks['tab-c']).toBeUndefined();
    expect(state().loadErrors['tab-c']).toBe(
      'This notebook was not found in your workspace. It may have been deleted on another device.'
    );
  });

  it('cloud: invalid content and a missing body are load errors, an empty string is a new notebook', async () => {
    const cases: { content: string | null; error?: string }[] = [
      { content: 'not json', error: 'The cloud document is not valid JSON' },
      { content: '{"cells":[1]}', error: 'The cloud notebook contains an invalid cell entry' },
      { content: null, error: 'The saved copy of this notebook has no content.' },
      { content: '' }
    ];
    for (const { content, error } of cases) {
      useNotebookStore.setState({ notebooks: {}, savedHashes: {}, loadErrors: {} });
      useTabsStore.setState({ tabs: [cloudTab()], activeTabId: 'tab-c' });
      useCloudStore.setState({ hasLoaded: true, error: null, documents: [cloudDoc(content)] });
      const { unmount } = render(<Probe />);
      await settle();
      if (error) {
        expect(state().notebooks['tab-c']).toBeUndefined();
        expect(state().loadErrors['tab-c']).toBe(error);
      } else {
        expect(state().notebooks['tab-c']).toBeDefined();
        expect(state().loadErrors['tab-c']).toBeUndefined();
      }
      unmount();
    }
  });

  it('a saved notebook loads with nobody signed in: documents belong to the workspace, not the account', async () => {
    useAuthStore.setState({ token: null, loading: false });
    useCloudStore.setState({ hasLoaded: true, documents: [cloudDoc('{"cells":[]}')] });
    useTabsStore.setState({ tabs: [cloudTab()], activeTabId: 'tab-c' });

    render(<Probe />);
    await settle();

    expect(state().notebooks['tab-c']).toBeDefined();
    expect(state().loadErrors['tab-c']).toBeUndefined();
  });

  it('opening a v1 cloud notebook loads it cleanly with zero autosave writes', async () => {
    const content = JSON.stringify({
      cells: [{ id: 'c1', type: 'query', source: 'select 1' }]
    });
    useTabsStore.setState({ tabs: [cloudTab()], activeTabId: 'tab-c' });
    useCloudStore.setState({ hasLoaded: true, documents: [cloudDoc(content)] });

    render(<Probe />);
    await settle();
    expect(state().notebooks['tab-c'].doc.content[0].type).toBe('codeBlock');
    expect(state().isDirty('tab-c')).toBe(false);
    expect(createDocumentMock).not.toHaveBeenCalled();
    expect(updateDocumentMock).not.toHaveBeenCalled();
  });

  it('remote sync replaces a clean open cloud notebook silently and suppresses autosave', async () => {
    const initial = JSON.stringify({
      version: 2,
      title: 'Shared Note',
      doc: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'v1' }] }]
      },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    });
    const remoteUpdate = JSON.stringify({
      version: 2,
      title: 'Shared Note',
      doc: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'from remote' }] }]
      },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T01:00:00.000Z'
    });
    useTabsStore.setState({ tabs: [cloudTab()], activeTabId: 'tab-c' });
    useCloudStore.setState({
      hasLoaded: true,
      documents: [
        {
          ...cloudDoc(initial),
          updatedAt: '2026-01-01T00:00:00.000Z'
        }
      ]
    });

    render(<Probe />);
    await settle();
    expect(state().isDirty('tab-c')).toBe(false);

    await act(async () => {
      useCloudStore.setState({
        hasLoaded: true,
        documents: [
          {
            ...cloudDoc(remoteUpdate),
            updatedAt: '2026-01-01T01:00:00.000Z'
          }
        ]
      });
    });
    await settle();

    expect(JSON.stringify(state().notebooks['tab-c'].doc)).toContain('from remote');
    expect(state().isDirty('tab-c')).toBe(false);
    expect(createDocumentMock).not.toHaveBeenCalled();
    expect(updateDocumentMock).not.toHaveBeenCalled();
  });

  it('saves unsaved edits into a version that arrived from elsewhere, and shows the merged notebook', async () => {
    const initial = JSON.stringify({
      version: 2,
      title: 'Team Note',
      doc: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'base' }] }]
      },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    });
    const remoteUpdate = JSON.stringify({
      version: 2,
      title: 'Team Note',
      doc: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'remote change' }] }]
      },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T02:00:00.000Z'
    });
    // Main merges the save, since it names the text it was made from.
    updateDocumentMock.mockImplementation(async (_id, name, content, _c, _d, baseContent) => {
      expect(name).toBeUndefined();
      expect(String(baseContent)).toContain('"base"');
      return {
        ...cloudDoc(
          String(content).replace('my unsaved typing', 'remote change, my unsaved typing')
        ),
        updatedAt: '2026-01-01T03:00:00.000Z'
      };
    });

    useTabsStore.setState({ tabs: [cloudTab('tab-dirty', 'doc-1')], activeTabId: 'tab-dirty' });
    useCloudStore.setState({
      hasLoaded: true,
      documents: [{ ...cloudDoc(initial), updatedAt: '2026-01-01T00:00:00.000Z' }]
    });

    render(
      <StrictMode>
        <Probe />
      </StrictMode>
    );
    await settle();

    // Simulate local unsaved edit + pending debounce timer
    await act(async () => {
      state().setNotebookDoc('tab-dirty', {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'my unsaved typing' }] }]
      });
      scheduleNotebookAutosave('tab-dirty');
    });

    await act(async () => {
      useCloudStore.setState({
        hasLoaded: true,
        documents: [{ ...cloudDoc(remoteUpdate), updatedAt: '2026-01-01T02:00:00.000Z' }]
      });
    });
    await settle();

    await act(() => flushNotebookAutosave('tab-dirty'));
    await settle();

    expect(updateDocumentMock).toHaveBeenCalledTimes(1);
    expect(createDocumentMock).not.toHaveBeenCalled();
    expect(JSON.stringify(state().notebooks['tab-dirty'].doc)).toContain(
      'remote change, my unsaved typing'
    );
    expect(state().isDirty('tab-dirty')).toBe(false);
    expect(useDocumentConflictStore.getState().notices).toEqual([]);
  });

  it('takes a version of its own that was saved again meanwhile for no foreign edit', async () => {
    const saved = (text: string) =>
      JSON.stringify({
        version: 2,
        title: 'Team Note',
        doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] },
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z'
      });
    const type = (text: string) =>
      state().setNotebookDoc('tab-new', {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text }] }]
      });
    useTabsStore.setState({ tabs: [cloudTab('tab-new', 'doc-1')], activeTabId: 'tab-new' });
    state().loadNotebook('tab-new', JSON.parse(saved('BLOCK')));
    useCloudStore.setState({
      hasLoaded: true,
      documents: [{ ...cloudDoc(saved('BLOCK')), updatedAt: '2026-01-01T00:00:01.000Z' }]
    });
    render(<Probe />);
    // The first version is still being read when the second is saved and the user types on.
    type('BLOCK_A');
    state().markSaved('tab-new');
    useCloudStore.setState({
      documents: [{ ...cloudDoc(saved('BLOCK_A')), updatedAt: '2026-01-01T00:00:02.000Z' }]
    });
    type('BLOCK_A_INIT');
    await settle();

    expect(createDocumentMock).not.toHaveBeenCalled();
    expect(useDocumentConflictStore.getState().notices).toEqual([]);
    expect(JSON.stringify(state().notebooks['tab-new'].doc)).toContain('BLOCK_A_INIT');
  });

  it('a failing read of one tab does not stop later tabs from loading', async () => {
    readFileMock.mockImplementation((req: { filePath: string }) =>
      req.filePath === '/tmp/bad.dnb'
        ? Promise.reject(new Error('EACCES: permission denied'))
        : Promise.resolve('{"cells":[]}')
    );
    useTabsStore.setState({
      tabs: [fileTab('tab-bad', '/tmp/bad.dnb'), fileTab('tab-good', '/tmp/good.dnb')],
      activeTabId: 'tab-bad'
    });

    render(<Probe />);
    await settle();

    expect(state().loadErrors['tab-bad']).toBe('EACCES: permission denied');
    expect(state().notebooks['tab-bad']).toBeUndefined();
    expect(state().notebooks['tab-good']).toBeDefined();
  });

  it('a cloud list that arrives while a file read is in flight still loads the cloud tab', async () => {
    let finishFileRead: (val: string) => void = () => {};
    readFileMock.mockImplementation(
      () =>
        new Promise(resolve => {
          finishFileRead = resolve;
        })
    );
    useTabsStore.setState({
      tabs: [fileTab('tab-file', '/tmp/slow.dnb'), cloudTab('tab-late', 'doc-late')],
      activeTabId: 'tab-file'
    });

    render(<Probe />);
    await act(async () => {
      await new Promise(r => setTimeout(r, 10));
    });
    await act(async () => {
      useCloudStore.setState({
        hasLoaded: true,
        documents: [cloudDoc('{"cells":[]}', 'doc-late')]
      });
    });
    await act(async () => {
      finishFileRead('{"cells":[]}');
      await new Promise(r => setTimeout(r, 20));
    });

    expect(state().loadErrors['tab-late']).toBeUndefined();
    expect(state().notebooks['tab-late']).toBeDefined();
    expect(state().notebooks['tab-file']).toBeDefined();
  });

  it('a tab with no file or cloud document opens as a new notebook', async () => {
    useTabsStore.setState({
      tabs: [
        {
          id: 'tab-new',
          title: 'Untitled',
          extension: { kind: 'notebook', payload: {} }
        } as EditorTab
      ],
      activeTabId: 'tab-new'
    });
    render(<Probe />);
    await settle();
    expect(state().notebooks['tab-new']).toBeDefined();
    expect(state().isDirty('tab-new')).toBe(true);
  });

  it('StrictMode: a double mount reads the file once and loads it once', async () => {
    useTabsStore.setState({ tabs: [fileTab()], activeTabId: 'tab-1' });
    readFileMock.mockResolvedValue('{"cells":[]}');

    render(
      <StrictMode>
        <Probe />
      </StrictMode>
    );
    await settle();

    expect(readFileMock).toHaveBeenCalledTimes(1);
    expect(state().notebooks['tab-1']).toBeDefined();
    expect(state().loadErrors['tab-1']).toBeUndefined();
  });

  it('uses cloud document name for old v1 metadata.title and conflict copies without writing on open', async () => {
    const v1Old = JSON.stringify({
      version: 1,
      metadata: { title: 'Untitled Notebook' },
      cells: [{ id: 'c1', type: 'markdown', source: 'V1 notes' }]
    });
    const staleConflict = JSON.stringify({
      version: 2,
      title: 'Original Title',
      doc: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'mine' }] }]
      },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    });

    useTabsStore.setState({
      tabs: [
        {
          ...cloudTab('tab-v1', 'doc-v1'),
          title: 'Prod Notes'
        },
        {
          ...cloudTab('tab-conflict', 'doc-conflict'),
          title: 'Original Title (conflict 2026-11-26 12-00)'
        }
      ],
      activeTabId: 'tab-v1'
    });
    useCloudStore.setState({
      hasLoaded: true,
      documents: [
        { ...cloudDoc(v1Old, 'doc-v1'), name: 'Prod Notes', updatedAt: '2026-01-01T00:00:00.000Z' },
        {
          ...cloudDoc(staleConflict, 'doc-conflict'),
          name: 'Original Title (conflict 2026-11-26 12-00)',
          updatedAt: '2026-01-01T00:00:00.000Z'
        }
      ]
    });

    render(<Probe />);
    await settle();

    expect(state().notebooks['tab-v1']?.title).toBe('Prod Notes');
    expect(state().notebooks['tab-conflict']?.title).toBe(
      'Original Title (conflict 2026-11-26 12-00)'
    );
    expect(state().isDirty('tab-v1')).toBe(false);
    expect(state().isDirty('tab-conflict')).toBe(false);
    expect(updateDocumentMock).not.toHaveBeenCalled();
    expect(createDocumentMock).not.toHaveBeenCalled();
  });

  it('applies remote renames to both open page title and tab title without marking dirty', async () => {
    const v2 = JSON.stringify({
      version: 2,
      title: 'Initial Name',
      doc: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }]
      },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    });
    useTabsStore.setState({
      tabs: [{ ...cloudTab('tab-r', 'doc-r'), title: 'Initial Name' }],
      activeTabId: 'tab-r'
    });
    useCloudStore.setState({
      hasLoaded: true,
      documents: [
        { ...cloudDoc(v2, 'doc-r'), name: 'Initial Name', updatedAt: '2026-01-01T00:00:00.000Z' }
      ]
    });

    render(<Probe />);
    await settle();
    expect(state().notebooks['tab-r']?.title).toBe('Initial Name');

    // Remote device renames the document (updatedAt + cloudDoc.name changed, JSON title may or may not change)
    await act(async () => {
      useCloudStore.setState({
        hasLoaded: true,
        documents: [
          {
            ...cloudDoc(v2, 'doc-r'),
            name: 'Remote Renamed',
            updatedAt: '2026-01-01T02:00:00.000Z'
          }
        ]
      });
    });
    await settle();

    expect(state().notebooks['tab-r']?.title).toBe('Remote Renamed');
    expect(useTabsStore.getState().tabs.find(t => t.id === 'tab-r')?.title).toBe('Remote Renamed');
    expect(state().isDirty('tab-r')).toBe(false);
    expect(updateDocumentMock).not.toHaveBeenCalled();
    expect(createDocumentMock).not.toHaveBeenCalled();
  });

  it('gives an unbound new notebook tab its tab title as initial document title', async () => {
    useTabsStore.setState({
      tabs: [
        {
          id: 'tab-new-named',
          title: 'Scratch',
          extension: { kind: 'notebook', payload: {} }
        } as EditorTab
      ],
      activeTabId: 'tab-new-named'
    });
    render(<Probe />);
    await settle();
    expect(state().notebooks['tab-new-named']?.title).toBe('Scratch');
  });

  it('replaces a clean open v2 tab silently when cloud updates to v1 without forking a second copy', async () => {
    const initialV2 = JSON.stringify({
      version: 2,
      title: 'Shared Note',
      doc: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'v2 local' }] }]
      },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    });
    const remoteV1 = JSON.stringify({
      version: 1,
      cells: [{ id: 'c1', type: 'markdown', source: 'v1 from old app' }]
    });
    useTabsStore.setState({ tabs: [cloudTab()], activeTabId: 'tab-c' });
    useCloudStore.setState({
      hasLoaded: true,
      documents: [{ ...cloudDoc(initialV2), updatedAt: '2026-01-01T00:00:00.000Z' }]
    });

    render(<Probe />);
    await settle();
    expect(state().isDirty('tab-c')).toBe(false);

    await act(async () => {
      useCloudStore.setState({
        hasLoaded: true,
        documents: [{ ...cloudDoc(remoteV1), updatedAt: '2026-01-01T02:00:00.000Z' }]
      });
    });
    await settle();

    expect(JSON.stringify(state().notebooks['tab-c'].doc)).toContain('v1 from old app');
    expect(state().isDirty('tab-c')).toBe(false);
    expect(createDocumentMock).not.toHaveBeenCalled();
    expect(updateDocumentMock).not.toHaveBeenCalled();
    expect(useDocumentConflictStore.getState().notices).toHaveLength(0);
  });

  it('forks one v2 conflict copy when a dirty open v2 tab sees a non-equivalent cloud v1 update, and skips fork when equivalent', async () => {
    const initialV2 = JSON.stringify({
      version: 2,
      title: 'Team Note',
      doc: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'base' }] }]
      },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    });
    const equivalentV1 = JSON.stringify({
      version: 1,
      cells: [{ id: 'c1', type: 'markdown', source: 'base' }]
    });
    const differentV1 = JSON.stringify({
      version: 1,
      cells: [{ id: 'c1', type: 'markdown', source: 'old app v1 edit' }]
    });
    createDocumentMock.mockResolvedValueOnce({
      id: 'fork-v1-doc',
      userId: 'u1',
      name: 'Team Note (conflict 20260101-0200)',
      type: 'notebook',
      content: initialV2,
      createdAt: '2026-01-01T02:00:00.000Z',
      updatedAt: '2026-01-01T02:00:00.000Z'
    });

    useTabsStore.setState({
      tabs: [{ ...cloudTab('tab-dirty', 'doc-1'), title: 'Team Note' }],
      activeTabId: 'tab-dirty'
    });
    useCloudStore.setState({
      hasLoaded: true,
      documents: [
        { ...cloudDoc(initialV2), name: 'Team Note', updatedAt: '2026-01-01T00:00:00.000Z' }
      ]
    });

    render(<Probe />);
    await settle();

    await act(async () => {
      state().setNotebookDoc('tab-dirty', {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'unsaved v2 typing' }] }]
      });
    });

    // Equivalent v1 matching savedHash does not fork or drop unsaved typing.
    await act(async () => {
      useCloudStore.setState({
        hasLoaded: true,
        documents: [
          { ...cloudDoc(equivalentV1), name: 'Team Note', updatedAt: '2026-01-01T01:00:00.000Z' }
        ]
      });
    });
    await settle();
    expect(createDocumentMock).not.toHaveBeenCalled();
    expect(JSON.stringify(state().notebooks['tab-dirty'].doc)).toContain('unsaved v2 typing');

    // Divergent v1 forks local v2 conflict copy and replaces tab with cloud v1.
    await act(async () => {
      useCloudStore.setState({
        hasLoaded: true,
        documents: [
          { ...cloudDoc(differentV1), name: 'Team Note', updatedAt: '2026-01-01T02:00:00.000Z' }
        ]
      });
    });
    await settle();

    expect(createDocumentMock).toHaveBeenCalledTimes(1);
    expect(String(createDocumentMock.mock.calls[0][2])).toContain('unsaved v2 typing');
    expect(String(createDocumentMock.mock.calls[0][2])).toContain('"version":2');
    expect(JSON.stringify(state().notebooks['tab-dirty'].doc)).toContain('old app v1 edit');
    expect(state().isDirty('tab-dirty')).toBe(false);
    expect(useDocumentConflictStore.getState().notices).toHaveLength(1);
  });

  it('does not fork a second conflict copy if cloudStore re-emits while createDocument is in flight', async () => {
    const initialV2 = JSON.stringify({
      version: 2,
      title: 'Race Note',
      doc: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'base' }] }]
      },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    });
    const remoteV1 = JSON.stringify({
      version: 1,
      cells: [{ id: 'c1', type: 'markdown', source: 'remote v1 race' }]
    });

    let resolveCreate: (doc: CloudDocument) => void = () => {};
    createDocumentMock.mockImplementationOnce(
      () =>
        new Promise<CloudDocument>(resolve => {
          resolveCreate = resolve;
        })
    );

    useTabsStore.setState({
      tabs: [{ ...cloudTab('tab-dirty', 'doc-1'), title: 'Race Note' }],
      activeTabId: 'tab-dirty'
    });
    useCloudStore.setState({
      hasLoaded: true,
      documents: [
        { ...cloudDoc(initialV2), name: 'Race Note', updatedAt: '2026-01-01T00:00:00.000Z' }
      ]
    });

    render(<Probe />);
    await settle();

    await act(async () => {
      state().setNotebookDoc('tab-dirty', {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'local race typing' }] }]
      });
    });

    await act(async () => {
      useCloudStore.setState({
        hasLoaded: true,
        documents: [
          { ...cloudDoc(remoteV1), name: 'Race Note', updatedAt: '2026-01-01T02:00:00.000Z' }
        ]
      });
    });
    await settle();

    // Another cloudStore emission arrives while createDocument is still awaiting.
    await act(async () => {
      useCloudStore.setState(s => ({ ...s, documents: [...s.documents] }));
    });

    await act(async () => {
      resolveCreate({
        id: 'fork-race-1',
        userId: 'u1',
        name: 'Race Note (conflict 20260101-0200)',
        type: 'notebook',
        content: initialV2,
        createdAt: '2026-01-01T02:00:00.000Z',
        updatedAt: '2026-01-01T02:00:00.000Z'
      });
    });
    await settle();

    expect(createDocumentMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(state().notebooks['tab-dirty'].doc)).toContain('remote v1 race');
    expect(state().isDirty('tab-dirty')).toBe(false);
    expect(useDocumentConflictStore.getState().notices).toHaveLength(1);
  });

  it('marks an already-open clean cloud tab with deleted notice when removed remotely, non-editable and closable without errors', async () => {
    const initialV2 = JSON.stringify({
      version: 2,
      title: 'Remote Deleted',
      doc: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'clean body' }] }]
      },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    });
    useTabsStore.setState({
      tabs: [{ ...cloudTab('tab-del-clean', 'doc-del-clean'), title: 'Remote Deleted' }],
      activeTabId: 'tab-del-clean'
    });
    useCloudStore.setState({
      hasLoaded: true,
      documents: [{ ...cloudDoc(initialV2, 'doc-del-clean'), name: 'Remote Deleted' }]
    });

    render(<Probe />);
    await settle();
    expect(state().notebooks['tab-del-clean']).toBeDefined();
    expect(state().isDirty('tab-del-clean')).toBe(false);

    // Remote delete removes doc from cloudStore
    await act(async () => {
      useCloudStore.setState({ hasLoaded: true, error: null, documents: [] });
    });
    await settle();

    expect(state().notebooks['tab-del-clean']).toBeUndefined();
    expect(state().loadErrors['tab-del-clean']).toBe(
      'This notebook was not found in your workspace. It may have been deleted on another device.'
    );
    expect(createDocumentMock).not.toHaveBeenCalled();
    expect(updateDocumentMock).not.toHaveBeenCalled();

    // Closing the deleted tab completes with no errors
    await act(async () => {
      await useTabsStore.getState().closeTab('tab-del-clean');
    });
    expect(useTabsStore.getState().tabs).toHaveLength(0);
    expect(state().loadErrors['tab-del-clean']).toBeUndefined();
  });

  it('recreates a dirty open cloud tab when deleted remotely without losing edits, while ignoring local delete and workspace switch', async () => {
    const initialV2 = JSON.stringify({
      version: 2,
      title: 'Race Deleted',
      doc: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'base' }] }]
      },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    });
    createDocumentMock.mockResolvedValueOnce({
      id: 'doc-recreated-1',
      userId: 'u1',
      name: 'Race Deleted',
      type: 'notebook',
      content: initialV2,
      createdAt: '2026-01-01T03:00:00.000Z',
      updatedAt: '2026-01-01T03:00:00.000Z'
    });

    useTabsStore.setState({
      tabs: [{ ...cloudTab('tab-del-dirty', 'doc-del-dirty'), title: 'Race Deleted' }],
      activeTabId: 'tab-del-dirty'
    });
    useCloudStore.setState({
      hasLoaded: true,
      documents: [{ ...cloudDoc(initialV2, 'doc-del-dirty'), name: 'Race Deleted' }]
    });

    render(<Probe />);
    await settle();

    await act(async () => {
      state().setNotebookDoc('tab-del-dirty', {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'precious unsaved' }] }]
      });
      scheduleNotebookAutosave('tab-del-dirty');
    });

    await act(async () => {
      useCloudStore.setState({ hasLoaded: true, error: null, documents: [] });
    });
    await settle();

    expect(createDocumentMock).toHaveBeenCalledTimes(1);
    expect(String(createDocumentMock.mock.calls[0][2])).toContain('precious unsaved');
    expect(useTabsStore.getState().tabs[0].cloudDocumentId).toBe('doc-recreated-1');
    expect(state().loadErrors['tab-del-dirty']).toBeUndefined();
    expect(state().saveErrors['tab-del-dirty']).toBeUndefined();

    // Local delete must NOT resurrect the note even if cloudStore clears before closeTab runs
    createDocumentMock.mockClear();
    const { deleteCloudDocument } = await import('@renderer/utils/deleteCloudDocument');
    const mockCloudStore = {
      deleteDocument: vi.fn(async (id: string) => {
        useCloudStore.setState(s => ({
          documents: s.documents.filter(d => d.id !== id)
        }));
      })
    };
    await act(async () => {
      state().setNotebookDoc('tab-del-dirty', {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'local delete edit' }] }]
      });
      await deleteCloudDocument('doc-recreated-1', { cloudStore: mockCloudStore });
    });
    await settle();
    expect(createDocumentMock).not.toHaveBeenCalled();

    // Workspace switch must NOT recreate an old-workspace dirty tab
    const { useSyncStore } = await import('@renderer/store/sync.store');
    useTabsStore.setState({
      tabs: [{ ...cloudTab('tab-ws', 'doc-ws'), title: 'Old WS Note' }],
      activeTabId: 'tab-ws'
    });
    useCloudStore.setState({
      hasLoaded: true,
      documents: [{ ...cloudDoc(initialV2, 'doc-ws'), name: 'Old WS Note' }]
    });
    await settle();
    await act(async () => {
      state().setNotebookDoc('tab-ws', {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'ws edit' }] }]
      });
      useSyncStore.setState({ switchingWorkspace: true } as never);
      useCloudStore.setState({ hasLoaded: true, error: null, documents: [] });
    });
    await settle();
    expect(createDocumentMock).not.toHaveBeenCalled();
    useSyncStore.setState({ switchingWorkspace: false } as never);
  });

  it('reconciles missing clean and dirty workspace notebooks even when signed out', async () => {
    useAuthStore.setState({ token: null, user: null, loading: false });

    const initialV2 = JSON.stringify({
      version: 2,
      title: 'Local Note',
      doc: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'base' }] }]
      },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    });

    createDocumentMock.mockResolvedValueOnce({
      id: 'doc-local-dirty',
      userId: 'local',
      name: 'Local Dirty',
      type: 'notebook',
      content: initialV2,
      createdAt: '2026-01-01T02:00:00.000Z',
      updatedAt: '2026-01-01T02:00:00.000Z'
    });

    useTabsStore.setState({
      tabs: [
        { ...cloudTab('tab-local-clean', 'doc-local-clean'), title: 'Local Clean' },
        { ...cloudTab('tab-local-dirty', 'doc-local-dirty'), title: 'Local Dirty' }
      ],
      activeTabId: 'tab-local-dirty'
    });
    useCloudStore.setState({
      hasLoaded: true,
      documents: [
        { ...cloudDoc(initialV2, 'doc-local-clean'), name: 'Local Clean' },
        { ...cloudDoc(initialV2, 'doc-local-dirty'), name: 'Local Dirty' }
      ]
    });

    render(<Probe />);
    await settle();

    await act(async () => {
      state().setNotebookDoc('tab-local-dirty', {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'signed-out edit' }] }]
      });
    });

    await act(async () => {
      useCloudStore.setState({ hasLoaded: true, error: null, documents: [] });
    });
    await settle();

    expect(state().loadErrors['tab-local-clean']).toBe(
      'This notebook was not found in your workspace. It may have been deleted on another device.'
    );
    expect(createDocumentMock).toHaveBeenCalledTimes(1);
    expect(createDocumentMock.mock.calls[0][5]).toBe('doc-local-dirty');
    expect(String(createDocumentMock.mock.calls[0][2])).toContain('signed-out edit');
    expect(state().isDirty('tab-local-dirty')).toBe(false);
    cancelNotebookAutosave('tab-local-clean');
    cancelNotebookAutosave('tab-local-dirty');
  });

  it('waits for in-flight autosave flush before recreating and barriers concurrent flushes during recreate', async () => {
    const initialV2 = JSON.stringify({
      version: 2,
      title: 'Race Flush Note',
      doc: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'base' }] }]
      },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    });

    let rejectInFlightUpdate!: (err: Error) => void;
    updateDocumentMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectInFlightUpdate = reject;
        })
    );

    let resolveCreate!: (doc: CloudDocument) => void;
    createDocumentMock.mockImplementationOnce(
      () =>
        new Promise<CloudDocument>(resolve => {
          resolveCreate = resolve;
        })
    );

    useTabsStore.setState({
      tabs: [{ ...cloudTab('tab-race-flush', 'doc-race-flush'), title: 'Race Flush Note' }],
      activeTabId: 'tab-race-flush'
    });
    useCloudStore.setState({
      hasLoaded: true,
      documents: [{ ...cloudDoc(initialV2, 'doc-race-flush'), name: 'Race Flush Note' }]
    });

    render(<Probe />);
    await settle();

    await act(async () => {
      state().setNotebookDoc('tab-race-flush', {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'first edit' }] }]
      });
    });

    let inFlightFlush!: Promise<void>;
    await act(async () => {
      inFlightFlush = flushNotebookAutosave('tab-race-flush').catch(() => {});
    });
    expect(updateDocumentMock).toHaveBeenCalledTimes(1);

    // Document disappears while doc:update is still in flight; reconcile must wait for it.
    await act(async () => {
      useCloudStore.setState({ hasLoaded: true, error: null, documents: [] });
    });
    await settle();
    expect(createDocumentMock).not.toHaveBeenCalled();

    // Now the stale doc:update fails with Document not found; reconcile wakes up and creates doc.
    await act(async () => {
      rejectInFlightUpdate(new Error('Document not found: doc-race-flush'));
      await inFlightFlush;
    });
    await settle();
    expect(createDocumentMock).toHaveBeenCalledTimes(1);

    // While createDocument is awaiting, user makes a newer edit and triggers flushNotebookAutosave.
    // The flush must wait for the recreate barrier instead of racing doc:update, then flush newer edit.
    let trailingFlush!: Promise<void>;
    updateDocumentMock.mockResolvedValueOnce({
      id: 'doc-race-flush',
      userId: 'u1',
      name: 'Race Flush Note',
      type: 'notebook',
      content: 'newer',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T05:00:00.000Z'
    });
    await act(async () => {
      state().setNotebookDoc('tab-race-flush', {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'newer mid-create edit' }] }]
      });
      trailingFlush = flushNotebookAutosave('tab-race-flush');
    });
    expect(updateDocumentMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveCreate({
        id: 'doc-race-flush',
        userId: 'u1',
        name: 'Race Flush Note',
        type: 'notebook',
        content: String(createDocumentMock.mock.calls[0][2]),
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T04:00:00.000Z'
      });
      await trailingFlush;
    });
    await settle();

    expect(updateDocumentMock).toHaveBeenCalledTimes(2);
    expect(String(updateDocumentMock.mock.calls[1][2])).toContain('newer mid-create edit');
    expect(state().saveErrors['tab-race-flush']).toBeUndefined();
    expect(state().isDirty('tab-race-flush')).toBe(false);
    expect(useCloudStore.getState().documents.find(d => d.id === 'doc-race-flush')?.updatedAt).toBe(
      '2026-01-01T05:00:00.000Z'
    );
    cancelNotebookAutosave('tab-race-flush');
  });
});
