// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDashboardStore } from './dashboard.store';
import type { CloudDocument } from '@shared/types/document.types';

const { useAuthStore } = await import('@renderer/store/auth.store');
const { useCloudStore } = await import('@renderer/store/cloud.store');
const { useTabsStore } = await import('@renderer/store/tabs.store');
type EditorTab = ReturnType<typeof useTabsStore.getState>['tabs'][number];

const readFileMock = vi.fn();

vi.mock('@renderer/bridge/api', () => ({
  api: {
    file: {
      read: vi.fn(opts => opts)
    },
    sync: {
      loadTabs: vi.fn().mockResolvedValue(null)
    }
  },
  invoke: vi.fn((req: { filePath?: string } | undefined) => {
    if (req?.filePath !== undefined) {
      return readFileMock(req);
    }
    return Promise.resolve();
  })
}));

const { useDashboardInitializer } = await import('./useDashboardInitializer');

function Probe({ authInitialized = true }: { authInitialized?: boolean }) {
  useDashboardInitializer(authInitialized);
  return null;
}

beforeEach(() => {
  readFileMock.mockReset();
  useAuthStore.setState({ token: 'mock-token', loading: false });
  useDashboardStore.setState({ dashboards: {}, savedHashes: {}, loadErrors: {} });
  useCloudStore.setState({ documents: [], hasLoaded: false, error: null });
  useTabsStore.setState({ tabs: [], activeTabId: null });
});

afterEach(cleanup);

describe('useDashboardInitializer', () => {
  it('file read rejects: no document is created, loadErrors[tab.id] is set, nothing else changes', async () => {
    const tab: EditorTab = {
      id: 'tab-1',
      title: 'Orders Dashboard',
      extension: { kind: 'dashboard', payload: {} },
      filePath: '/tmp/orders.ddb'
    } as EditorTab;

    useTabsStore.setState({ tabs: [tab], activeTabId: tab.id });
    readFileMock.mockRejectedValueOnce(new Error('ENOENT: no such file or directory'));

    render(<Probe />);

    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });

    const dashboards = useDashboardStore.getState().dashboards;
    const loadErrors = useDashboardStore.getState().loadErrors;

    expect(dashboards['tab-1']).toBeUndefined();
    expect(loadErrors['tab-1']).toBe('ENOENT: no such file or directory');
  });

  it('file content is not json, is null, is [], has widgets: "x": each is a load error; {} and {"widgets":[]} load fine', async () => {
    const invalidCases = [
      { content: 'not json', error: 'The file is not valid JSON' },
      { content: 'null', error: 'The dashboard file is not a valid dashboard object' },
      { content: '[]', error: 'The dashboard file is not a valid dashboard object' },
      { content: '{"widgets": "x"}', error: 'The dashboard file has no widget list' }
    ];

    for (const { content, error } of invalidCases) {
      useDashboardStore.setState({ dashboards: {}, savedHashes: {}, loadErrors: {} });
      const tab: EditorTab = {
        id: 'tab-invalid',
        title: 'Invalid Dashboard',
        extension: { kind: 'dashboard', payload: {} },
        filePath: '/tmp/invalid.ddb'
      } as EditorTab;
      useTabsStore.setState({ tabs: [tab], activeTabId: tab.id });
      readFileMock.mockResolvedValueOnce(content);

      const { unmount } = render(<Probe />);
      await act(async () => {
        await new Promise(r => setTimeout(r, 20));
      });

      expect(useDashboardStore.getState().dashboards['tab-invalid']).toBeUndefined();
      expect(useDashboardStore.getState().loadErrors['tab-invalid']).toBe(error);
      unmount();
    }

    const validCases = ['{}', '{"widgets":[]}'];
    for (const content of validCases) {
      useDashboardStore.setState({ dashboards: {}, savedHashes: {}, loadErrors: {} });
      const tab: EditorTab = {
        id: 'tab-valid',
        title: 'Valid Dashboard',
        extension: { kind: 'dashboard', payload: {} },
        filePath: '/tmp/valid.ddb'
      } as EditorTab;
      useTabsStore.setState({ tabs: [tab], activeTabId: tab.id });
      readFileMock.mockResolvedValueOnce(content);

      const { unmount } = render(<Probe />);
      await act(async () => {
        await new Promise(r => setTimeout(r, 20));
      });

      expect(useDashboardStore.getState().dashboards['tab-valid']).toBeDefined();
      expect(useDashboardStore.getState().dashboards['tab-valid'].widgets).toEqual([]);
      expect(useDashboardStore.getState().savedHashes['tab-valid']).toBeDefined();
      expect(useDashboardStore.getState().isDirty('tab-valid')).toBe(false);
      expect(useDashboardStore.getState().loadErrors['tab-valid']).toBeUndefined();
      unmount();
    }
  });

  it('cloud: before hasLoaded the tab stays pending; after load with doc present it loads; after load with doc missing it is a load error', async () => {
    const tab: EditorTab = {
      id: 'tab-cloud',
      title: 'Cloud Dashboard',
      extension: { kind: 'dashboard', payload: {} },
      cloudDocumentId: 'cloud-doc-1'
    } as EditorTab;

    useTabsStore.setState({ tabs: [tab], activeTabId: tab.id });
    useCloudStore.setState({ documents: [], hasLoaded: false, error: null });

    render(<Probe />);
    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });

    // Before hasLoaded: pending (no document, no error)
    expect(useDashboardStore.getState().dashboards['tab-cloud']).toBeUndefined();
    expect(useDashboardStore.getState().loadErrors['tab-cloud']).toBeUndefined();

    // After load with document present:
    await act(async () => {
      useCloudStore.setState({
        hasLoaded: true,
        documents: [
          {
            id: 'cloud-doc-1',
            name: 'Cloud Dashboard',
            type: 'dashboard',
            content: '{"widgets":[]}'
          } as CloudDocument
        ]
      });
    });

    expect(useDashboardStore.getState().dashboards['tab-cloud']).toBeDefined();
    expect(useDashboardStore.getState().loadErrors['tab-cloud']).toBeUndefined();

    // Missing cloud document case:
    cleanup();
    useDashboardStore.setState({ dashboards: {}, savedHashes: {}, loadErrors: {} });
    useCloudStore.setState({ documents: [], hasLoaded: true, error: null });

    render(<Probe />);
    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });

    expect(useDashboardStore.getState().dashboards['tab-cloud']).toBeUndefined();
    expect(useDashboardStore.getState().loadErrors['tab-cloud']).toBe(
      'This dashboard was not found in your workspace. It may have been deleted on another device.'
    );
  });

  it('cloud: hasLoaded true + error set + document present loads fine', async () => {
    const tab: EditorTab = {
      id: 'tab-cloud-with-err',
      title: 'Cloud Dashboard',
      extension: { kind: 'dashboard', payload: {} },
      cloudDocumentId: 'cloud-doc-err-1'
    } as EditorTab;

    useTabsStore.setState({ tabs: [tab], activeTabId: tab.id });
    useCloudStore.setState({
      hasLoaded: true,
      error: 'Failed to delete unrelated folder',
      documents: [
        {
          id: 'cloud-doc-err-1',
          name: 'Cloud Dashboard',
          type: 'dashboard',
          content: '{"widgets":[]}'
        } as CloudDocument
      ]
    });

    render(<Probe />);
    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });

    expect(useDashboardStore.getState().dashboards['tab-cloud-with-err']).toBeDefined();
    expect(useDashboardStore.getState().loadErrors['tab-cloud-with-err']).toBeUndefined();
  });

  it('a saved dashboard loads with nobody signed in: documents belong to the workspace, not the account', async () => {
    useAuthStore.setState({ token: null, loading: false });
    useCloudStore.setState({
      hasLoaded: true,
      documents: [
        {
          id: 'cloud-doc-so',
          name: 'Cloud Dashboard',
          type: 'dashboard',
          content: '{"widgets":[]}'
        } as CloudDocument
      ]
    });
    useTabsStore.setState({
      tabs: [
        {
          id: 'tab-signed-out',
          title: 'Cloud Dashboard',
          extension: { kind: 'dashboard', payload: {} },
          cloudDocumentId: 'cloud-doc-so'
        } as EditorTab
      ],
      activeTabId: 'tab-signed-out'
    });

    render(<Probe authInitialized={true} />);
    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });

    expect(useDashboardStore.getState().dashboards['tab-signed-out']).toBeDefined();
    expect(useDashboardStore.getState().loadErrors['tab-signed-out']).toBeUndefined();
  });

  it('a failing read of one tab does not stop later tabs from loading in the same run', async () => {
    readFileMock.mockImplementation((req: { filePath: string }) =>
      req.filePath === '/tmp/bad.ddb'
        ? Promise.reject(new Error('EACCES: permission denied'))
        : Promise.resolve('{"widgets":[]}')
    );

    const bad: EditorTab = {
      id: 'tab-bad',
      title: 'Bad',
      extension: { kind: 'dashboard', payload: {} },
      filePath: '/tmp/bad.ddb'
    } as EditorTab;
    const good: EditorTab = {
      id: 'tab-good',
      title: 'Good',
      extension: { kind: 'dashboard', payload: {} },
      filePath: '/tmp/good.ddb'
    } as EditorTab;
    useTabsStore.setState({ tabs: [bad, good], activeTabId: bad.id });

    render(<Probe />);
    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });

    expect(useDashboardStore.getState().loadErrors['tab-bad']).toBe('EACCES: permission denied');
    expect(useDashboardStore.getState().dashboards['tab-bad']).toBeUndefined();
    expect(useDashboardStore.getState().dashboards['tab-good']).toBeDefined();
    expect(useDashboardStore.getState().savedHashes['tab-good']).toBeDefined();
  });

  it('a cloud list that arrives while a file read is in flight loads the cloud tab once that read finishes', async () => {
    let finishFileRead: (val: string) => void = () => {};
    readFileMock.mockImplementation(
      () =>
        new Promise(resolve => {
          finishFileRead = resolve;
        })
    );

    const fileTab: EditorTab = {
      id: 'tab-file',
      title: 'File',
      extension: { kind: 'dashboard', payload: {} },
      filePath: '/tmp/slow.ddb'
    } as EditorTab;
    const cloudTab: EditorTab = {
      id: 'tab-cloud-late',
      title: 'Cloud',
      extension: { kind: 'dashboard', payload: {} },
      cloudDocumentId: 'cloud-doc-late'
    } as EditorTab;
    useTabsStore.setState({ tabs: [fileTab, cloudTab], activeTabId: fileTab.id });
    useCloudStore.setState({ documents: [], hasLoaded: false, error: null });

    render(<Probe />);
    await act(async () => {
      await new Promise(r => setTimeout(r, 10));
    });

    // The cloud list arrives while the file read is still in flight: this re-runs the effect.
    await act(async () => {
      useCloudStore.setState({
        hasLoaded: true,
        documents: [
          {
            id: 'cloud-doc-late',
            name: 'Cloud',
            type: 'dashboard',
            content: '{"widgets":[]}'
          } as CloudDocument
        ]
      });
    });

    // The first run's read finishes now; it must not walk on with its empty cloud list.
    await act(async () => {
      finishFileRead('{"widgets":[]}');
      await new Promise(r => setTimeout(r, 20));
    });

    expect(useDashboardStore.getState().loadErrors['tab-cloud-late']).toBeUndefined();
    expect(useDashboardStore.getState().dashboards['tab-cloud-late']).toBeDefined();
    expect(useDashboardStore.getState().dashboards['tab-file']).toBeDefined();
  });

  it('cloud: invalid content and a missing body are load errors, an empty string is a new dashboard', async () => {
    const cases: { content: string | null; error?: string }[] = [
      { content: 'not json', error: 'The cloud document is not valid JSON' },
      {
        content: '{"widgets":[null]}',
        error: 'The cloud dashboard contains an invalid widget entry'
      },
      { content: null, error: 'The saved copy of this dashboard has no content.' },
      { content: '' }
    ];

    for (const { content, error } of cases) {
      useDashboardStore.setState({ dashboards: {}, savedHashes: {}, loadErrors: {} });
      const tab: EditorTab = {
        id: 'tab-cloud-content',
        title: 'Cloud',
        extension: { kind: 'dashboard', payload: {} },
        cloudDocumentId: 'cloud-doc-content'
      } as EditorTab;
      useTabsStore.setState({ tabs: [tab], activeTabId: tab.id });
      useCloudStore.setState({
        hasLoaded: true,
        error: null,
        documents: [
          {
            id: 'cloud-doc-content',
            name: 'Cloud',
            type: 'dashboard',
            content
          } as unknown as CloudDocument
        ]
      });

      const { unmount } = render(<Probe />);
      await act(async () => {
        await new Promise(r => setTimeout(r, 20));
      });

      if (error) {
        expect(useDashboardStore.getState().dashboards['tab-cloud-content']).toBeUndefined();
        expect(useDashboardStore.getState().loadErrors['tab-cloud-content']).toBe(error);
      } else {
        expect(useDashboardStore.getState().dashboards['tab-cloud-content']).toBeDefined();
        expect(useDashboardStore.getState().loadErrors['tab-cloud-content']).toBeUndefined();
      }
      unmount();
    }
  });

  it('cloud: a missing document after a failed sync reports the sync error, not "not found"', async () => {
    const tab: EditorTab = {
      id: 'tab-cloud-sync-err',
      title: 'Cloud',
      extension: { kind: 'dashboard', payload: {} },
      cloudDocumentId: 'cloud-doc-gone'
    } as EditorTab;
    useTabsStore.setState({ tabs: [tab], activeTabId: tab.id });
    useCloudStore.setState({ hasLoaded: true, documents: [], error: 'Network request failed' });

    render(<Probe />);
    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });

    expect(useDashboardStore.getState().loadErrors['tab-cloud-sync-err']).toContain(
      'Network request failed'
    );
  });

  it('cloud tabs stay pending (no error) while auth is not initialized', async () => {
    useAuthStore.setState({ token: null, loading: false });
    const tab: EditorTab = {
      id: 'tab-cloud-boot',
      title: 'Cloud',
      extension: { kind: 'dashboard', payload: {} },
      cloudDocumentId: 'cloud-doc-boot'
    } as EditorTab;
    useTabsStore.setState({ tabs: [tab], activeTabId: tab.id });

    render(<Probe authInitialized={false} />);
    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });

    expect(useDashboardStore.getState().dashboards['tab-cloud-boot']).toBeUndefined();
    expect(useDashboardStore.getState().loadErrors['tab-cloud-boot']).toBeUndefined();
  });

  it('never-saved tab (no filePath, no cloudDocumentId) still gets createDashboard', async () => {
    const tab: EditorTab = {
      id: 'tab-new',
      title: 'New Dashboard',
      extension: { kind: 'dashboard', payload: {} }
    } as EditorTab;

    useTabsStore.setState({ tabs: [tab], activeTabId: tab.id });

    render(<Probe />);
    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });

    expect(useDashboardStore.getState().dashboards['tab-new']).toBeDefined();
    expect(useDashboardStore.getState().loadErrors['tab-new']).toBeUndefined();
    expect(useDashboardStore.getState().dashboards['tab-new'].widgets).toEqual([]);
  });

  it('under <StrictMode> a successful file load calls the read once per mount pair at most and ends with exactly one document; clearing the error (clearLoadError) triggers one new load attempt', async () => {
    const tab: EditorTab = {
      id: 'tab-strict',
      title: 'Strict Dashboard',
      extension: { kind: 'dashboard', payload: {} },
      filePath: '/tmp/strict.ddb'
    } as EditorTab;

    useTabsStore.setState({ tabs: [tab], activeTabId: tab.id });
    readFileMock.mockImplementation(
      () => new Promise(resolve => setTimeout(() => resolve('{"widgets":[]}'), 10))
    );

    render(
      <StrictMode>
        <Probe />
      </StrictMode>
    );

    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });

    // StrictMode mounts twice, but read is called once per mount pair at most
    expect(readFileMock).toHaveBeenCalledTimes(1);
    expect(Object.keys(useDashboardStore.getState().dashboards)).toEqual(['tab-strict']);

    // Now test clearing the error triggers one new load attempt:
    cleanup();
    useDashboardStore.setState({ dashboards: {}, savedHashes: {}, loadErrors: {} });
    readFileMock.mockReset();
    readFileMock.mockRejectedValueOnce(new Error('Temporary read error'));

    render(
      <StrictMode>
        <Probe />
      </StrictMode>
    );

    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });

    expect(readFileMock).toHaveBeenCalledTimes(1);
    expect(useDashboardStore.getState().loadErrors['tab-strict']).toBe('Temporary read error');
    expect(useDashboardStore.getState().dashboards['tab-strict']).toBeUndefined();

    // Retry: clearing the error triggers one new load attempt
    readFileMock.mockResolvedValueOnce('{"widgets":[]}');
    await act(async () => {
      useDashboardStore.getState().clearLoadError('tab-strict');
    });

    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });

    expect(readFileMock).toHaveBeenCalledTimes(2);
    expect(useDashboardStore.getState().loadErrors['tab-strict']).toBeUndefined();
    expect(useDashboardStore.getState().dashboards['tab-strict']).toBeDefined();
  });

  it('store: removeDashboard clears loadErrors', () => {
    const tabId = 'tab-err';
    useDashboardStore.getState().setLoadError(tabId, 'Error message');
    expect(useDashboardStore.getState().loadErrors[tabId]).toBe('Error message');

    useDashboardStore.getState().removeDashboard(tabId);
    expect(useDashboardStore.getState().loadErrors[tabId]).toBeUndefined();
  });

  it('guards against applying a late read result or a late read error after the tab was closed', async () => {
    const pending: { resolve: (v: string) => void; reject: (e: Error) => void }[] = [];
    readFileMock.mockImplementation(
      () =>
        new Promise<string>((resolve, reject) => {
          pending.push({ resolve, reject });
        })
    );

    for (const outcome of ['resolve', 'reject'] as const) {
      pending.length = 0;
      useDashboardStore.setState({ dashboards: {}, savedHashes: {}, loadErrors: {} });
      const tab: EditorTab = {
        id: 'tab-closing',
        title: 'Closing Dashboard',
        extension: { kind: 'dashboard', payload: {} },
        filePath: '/tmp/closing.ddb'
      } as EditorTab;
      useTabsStore.setState({ tabs: [tab], activeTabId: tab.id });

      const { unmount } = render(<Probe />);

      // Tab is closed while the read is pending
      await act(async () => {
        useTabsStore.setState({ tabs: [], activeTabId: null });
      });

      await act(async () => {
        if (outcome === 'resolve') pending[0].resolve('{"widgets":[]}');
        else pending[0].reject(new Error('ENOENT'));
        await new Promise(r => setTimeout(r, 20));
      });

      expect(useDashboardStore.getState().dashboards['tab-closing']).toBeUndefined();
      expect(useDashboardStore.getState().loadErrors['tab-closing']).toBeUndefined();
      unmount();
    }
  });

  it('shows what another window saved, unless it has edits of its own or the list is an old one', async () => {
    const stored = (title: string, second: number) =>
      ({
        id: 'd1',
        type: 'dashboard',
        name: 'Sales',
        content: JSON.stringify({
          version: 2,
          metadata: { title, createdAt: 'x', updatedAt: 'x' },
          widgets: []
        }),
        createdAt: '2026-12-30T00:00:00.000Z',
        updatedAt: `2026-12-30T00:00:0${second}.000Z`
      }) as CloudDocument;
    const show = (document: CloudDocument) =>
      act(async () => useCloudStore.setState({ documents: [document], hasLoaded: true }));
    const shown = () => useDashboardStore.getState().dashboards['tab-1']?.metadata.title;
    const tab = {
      id: 'tab-1',
      title: 'Sales',
      cloudDocumentId: 'd1',
      extension: { kind: 'dashboard', payload: { docId: 'd1', mode: 'view' } }
    } as unknown as EditorTab;
    useTabsStore.setState({ tabs: [tab], activeTabId: tab.id });
    render(<Probe />);

    await show(stored('first', 1));
    await vi.waitFor(() => expect(shown()).toBe('first'));
    await show(stored('second', 3));
    expect(shown()).toBe('second');
    await show(stored('first', 1));
    expect(shown()).toBe('second');

    act(() => useDashboardStore.getState().setDashboardTitle('tab-1', 'mine'));
    await show(stored('third', 4));
    expect(shown()).toBe('mine');
  });
});
