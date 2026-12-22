// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CloudDocument } from '@shared/types/document.types';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';
import { activateRendererExtensions } from '@host/renderer/lifecycle';
import { createEmptyNotebookV2 } from '@ext/notebook/shared/notebookDocument';
import { NotebookNavBar } from './NotebookNavBar';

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

describe('NotebookNavBar', () => {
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
      pendingTitleFocusTabIds: {},
      navHistory: {},
      navEpochs: {}
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('renders disabled back/forward arrows when there is no history (StrictMode safe)', () => {
    const doc = makeDoc('root', 'Root');
    useCloudStore.setState({ documents: [doc], hasLoaded: true });
    const tabId = useTabsStore
      .getState()
      .openCloudDocumentTab(doc.id, doc.name, 'notebook', doc.content);
    useNotebookStore.getState().loadNotebook(tabId, createEmptyNotebookV2('Root'));

    render(
      <StrictMode>
        <NotebookNavBar tabId={tabId} />
      </StrictMode>
    );

    const backBtn = screen.getByTestId('notebook-nav-back') as HTMLButtonElement;
    const forwardBtn = screen.getByTestId('notebook-nav-forward') as HTMLButtonElement;
    expect(backBtn.disabled).toBe(true);
    expect(forwardBtn.disabled).toBe(true);
    expect(backBtn.title).toBe('Back');
    expect(forwardBtn.title).toBe('Forward');
  });

  it('shows destination titles, skips deleted history entries, and navigates back/forward on click', async () => {
    const docA = makeDoc('a', 'Alpha', ['b']);
    const docB = makeDoc('b', 'Beta', ['c']);
    const docC = makeDoc('c', 'Gamma');
    useCloudStore.setState({ documents: [docA, docB, docC], hasLoaded: true });

    const tabId = useTabsStore
      .getState()
      .openCloudDocumentTab(
        docB.id,
        docB.name,
        'notebook',
        docB.content,
        '',
        undefined,
        undefined,
        {
          viaParentDocId: 'a'
        }
      );
    useNotebookStore.getState().loadNotebook(tabId, createEmptyNotebookV2('Beta'));
    useNotebookStore.setState({
      navHistory: {
        [tabId]: {
          entries: [
            { docId: 'a' },
            { docId: 'b', viaParentDocId: 'a' },
            { docId: 'c', viaParentDocId: 'b' }
          ],
          index: 1
        }
      }
    });

    render(<NotebookNavBar tabId={tabId} />);

    const backBtn = screen.getByTestId('notebook-nav-back') as HTMLButtonElement;
    const forwardBtn = screen.getByTestId('notebook-nav-forward') as HTMLButtonElement;
    expect(backBtn.disabled).toBe(false);
    expect(forwardBtn.disabled).toBe(false);
    expect(backBtn.title).toBe('Back to Alpha');
    expect(forwardBtn.title).toBe('Forward to Gamma');
    expect(screen.getByTestId('breadcrumb-item-a').textContent).toBe('Alpha');

    fireEvent.click(backBtn);
    await vi.waitFor(() => {
      expect(useTabsStore.getState().tabs.find(t => t.id === tabId)?.cloudDocumentId).toBe('a');
    });
    expect(backBtn.disabled).toBe(true);
    expect(forwardBtn.disabled).toBe(false);
    expect(forwardBtn.title).toBe('Forward to Beta');

    // Delete Beta from cloudStore; Forward should now target Gamma directly.
    act(() => {
      useCloudStore.setState({ documents: [docA, docC], hasLoaded: true });
    });
    expect(forwardBtn.title).toBe('Forward to Gamma');
    fireEvent.click(forwardBtn);
    await vi.waitFor(() => {
      expect(useTabsStore.getState().tabs.find(t => t.id === tabId)?.cloudDocumentId).toBe('c');
    });
  });
});
