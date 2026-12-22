// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CloudDocument } from '@shared/types/document.types';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';
import { activateRendererExtensions } from '@host/renderer/lifecycle';
import { NotebookBreadcrumbs } from './NotebookBreadcrumbs';

const { RENDERER_EXTENSIONS } = await import('@ext/registry/rendererPackaged');
const { useCloudStore } = await import('@renderer/store/cloud.store');
const { useTabsStore } = await import('@renderer/store/tabs.store');
activateRendererExtensions(RENDERER_EXTENSIONS);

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

function makeDoc(id: string, name: string, childIds: string[] = []): CloudDocument {
  return {
    id,
    userId: 'u1',
    name,
    type: 'notebook',
    content: JSON.stringify({
      version: 2,
      title: name,
      doc: {
        type: 'doc',
        content:
          childIds.length > 0
            ? childIds.map(pageId => ({ type: 'pageBlock', attrs: { pageId, title: pageId } }))
            : [{ type: 'paragraph' }]
      },
      createdAt: '2026-11-27T00:00:00.000Z',
      updatedAt: '2026-11-27T00:00:00.000Z'
    }),
    createdAt: '2026-11-27T00:00:00.000Z',
    updatedAt: '2026-11-27T00:00:00.000Z'
  };
}

describe('NotebookBreadcrumbs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useCloudStore.setState({ documents: [], hasLoaded: true, error: null });
    useTabsStore.setState({ tabs: [], activeTabId: null });
    useNotebookStore.setState({
      notebooks: {},
      savedHashes: {},
      loadErrors: {},
      saveErrors: {},
      editorStates: {},
      pendingTitleFocusTabIds: {}
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('renders nothing for a root notebook without ancestors', () => {
    const root = makeDoc('root', 'Root');
    useCloudStore.setState({ documents: [root] });
    useTabsStore.setState({
      tabs: [
        {
          id: 'tab-root',
          title: 'Root',
          connectionId: '',
          cloudDocumentId: 'root',
          extension: { kind: 'notebook', payload: { docId: 'root' } },
          sql: '',
          isRunning: false,
          isDirty: false,
          pendingEdits: [],
          pendingDeletes: [],
          pendingInserts: []
        }
      ],
      activeTabId: 'tab-root'
    });

    const { container } = render(<NotebookBreadcrumbs tabId="tab-root" />);
    expect(container.firstChild).toBeNull();
  });

  it('renders clickable ancestors and collapses middle ancestors when deeper than 3', () => {
    const docs = [
      makeDoc('a', 'Alpha', ['b']),
      makeDoc('b', 'Beta', ['c']),
      makeDoc('c', 'Gamma', ['d']),
      makeDoc('d', 'Delta', ['e']),
      makeDoc('e', 'Epsilon')
    ];
    useCloudStore.setState({ documents: docs });
    useTabsStore.setState({
      tabs: [
        {
          id: 'tab-e',
          title: 'Epsilon',
          connectionId: '',
          cloudDocumentId: 'e',
          viaParentDocId: 'd',
          extension: { kind: 'notebook', payload: { docId: 'e' } },
          sql: '',
          isRunning: false,
          isDirty: false,
          pendingEdits: [],
          pendingDeletes: [],
          pendingInserts: []
        }
      ],
      activeTabId: 'tab-e'
    });

    const onNav = vi.fn();
    render(<NotebookBreadcrumbs tabId="tab-e" onNavigatePage={onNav} />);

    expect(screen.getByTestId('breadcrumb-item-a').textContent).toBe('Alpha');
    expect(screen.getByTestId('breadcrumb-item-d').textContent).toBe('Delta');
    expect(screen.queryByTestId('breadcrumb-item-b')).toBeNull();
    expect(screen.queryByTestId('breadcrumb-item-c')).toBeNull();

    const overflowBtn = screen.getByTestId('notebook-breadcrumbs-overflow');
    fireEvent.click(overflowBtn);
    expect(screen.getByText('Beta')).toBeDefined();
    expect(screen.getByText('Gamma')).toBeDefined();

    fireEvent.click(screen.getByText('Beta'));
    expect(onNav).toHaveBeenCalledWith('b');

    fireEvent.click(screen.getByTestId('breadcrumb-item-a'));
    expect(onNav).toHaveBeenCalledWith('a');

    fireEvent.click(screen.getByTestId('breadcrumb-item-d'), { ctrlKey: true });
    expect(onNav).toHaveBeenLastCalledWith('d', { newTab: true });

    fireEvent.click(screen.getByTestId('breadcrumb-item-a'), { metaKey: true });
    expect(onNav).toHaveBeenLastCalledWith('a', { newTab: true });
  });

  it('does not re-parse closed workspace documents when typing in an open notebook body', () => {
    const parent = makeDoc('p-open', 'Parent', ['c-open']);
    const child = makeDoc('c-open', 'Child');
    const unrelatedClosed = makeDoc('closed-other', 'Other Closed', ['leaf-z']);
    useCloudStore.setState({ documents: [parent, child, unrelatedClosed] });

    const tabId = useTabsStore
      .getState()
      .openCloudDocumentTab('c-open', 'Child', 'notebook', child.content);
    const parentTabId = useTabsStore
      .getState()
      .openCloudDocumentTab('p-open', 'Parent', 'notebook', parent.content);
    useNotebookStore
      .getState()
      .loadNotebook(tabId, JSON.parse(child.content) as ReturnType<typeof JSON.parse>);
    useNotebookStore
      .getState()
      .loadNotebook(parentTabId, JSON.parse(parent.content) as ReturnType<typeof JSON.parse>);

    const parseSpy = vi.spyOn(JSON, 'parse');
    render(<NotebookBreadcrumbs tabId={tabId} />);
    const callsAfterMount = parseSpy.mock.calls.filter(
      call =>
        typeof call[0] === 'string' &&
        call[0].includes('closed-other') === false &&
        call[0].includes('leaf-z')
    ).length;

    // Simulate keystrokes in open notebook body (no pageBlock added/removed).
    for (const text of ['a', 'ab', 'abc']) {
      useNotebookStore.getState().setNotebookDoc(tabId, {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text }] }]
      });
    }

    const closedDocParsesAfterTyping = parseSpy.mock.calls.filter(
      call => typeof call[0] === 'string' && call[0].includes('leaf-z')
    ).length;
    expect(closedDocParsesAfterTyping).toBe(callsAfterMount);
    parseSpy.mockRestore();
  });
});
