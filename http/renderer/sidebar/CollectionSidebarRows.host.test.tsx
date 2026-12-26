// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // The host's stores read the bridge when they load; nothing here calls it.
  const handler: ProxyHandler<() => void> = {
    get: (_target, name) => (name === 'then' ? undefined : new Proxy(() => undefined, handler)),
    apply: () => Promise.resolve(null)
  };
  Object.assign(window, { electron: new Proxy(() => undefined, handler) });
});

const { closeTabs, dropTabs, listTabs, openTab, hostTabs } = vi.hoisted(() => ({
  closeTabs: vi.fn(),
  dropTabs: vi.fn(),
  listTabs: vi.fn(),
  openTab: vi.fn(),
  hostTabs: vi.fn()
}));
vi.mock('@host/renderer/tabs', async importOriginal => ({
  ...(await importOriginal<typeof HostTabs>()),
  closeTabs,
  dropTabs,
  listTabs,
  openTab
}));
vi.mock('@host/renderer/cloudDocuments', async importOriginal => ({
  ...(await importOriginal<typeof HostDocuments>()),
  getHostTabs: hostTabs
}));
const { flushCollection, alert } = vi.hoisted(() => ({ flushCollection: vi.fn(), alert: vi.fn() }));
vi.mock('../collections/collectionAutosave', () => ({ flushCollection }));
vi.mock('@host/renderer/uiState', () => ({ hostDialogs: { alert } }));

import type * as HostDocuments from '@host/renderer/cloudDocuments';
import type { SidebarSectionTab } from '@host/renderer/sidebarSections';
import type * as HostTabs from '@host/renderer/tabs';
import { emptyCollection } from '@ext/http/shared/collectionDocument';
import { addFolder, addRequest, deleteItem, editRequest } from '@ext/http/shared/collectionEdits';
import { WHOLE_COLLECTION } from '@ext/http/shared/collectionTree';
import {
  editCollection,
  showCollection,
  useCollectionsStore
} from '../collections/collections.store';
import { openRequestTab } from '../collections/collectionTabs';
import { dropCollectionView, getCollectionView } from '../collections/collectionViews.store';
import { useEnvironmentsStore } from '../environments.store';
import { closeCollection } from './closeCollection';
import { CollectionSidebarRows } from './CollectionSidebarRows';
import { hideRequest, isAllInSidebar, showInSidebar } from './sidebarTree';

const ID = 'doc-1';
const requestTab = (requestId: string): SidebarSectionTab => ({
  id: `tab-${requestId}`,
  title: `Request ${requestId}`,
  extension: { kind: 'http-request', payload: { collectionId: ID, requestId } }
});
const own: SidebarSectionTab = {
  id: 'tab-own',
  title: 'API',
  extension: { kind: 'http-collection', payload: { docId: ID } }
};
const history: SidebarSectionTab = {
  id: 'tab-history',
  title: 'History of API',
  extension: { kind: 'http-history', payload: { collectionId: ID } }
};

const renderRows = (tabs: SidebarSectionTab[], activeTabId: string | null = null) =>
  render(
    <StrictMode>
      <CollectionSidebarRows
        id={ID}
        tabs={tabs}
        activeTabId={activeTabId}
        renderTabRow={(tabId, options) => (
          <p key={tabId} data-testid="tab">
            {options?.icon}
            {options?.label ?? tabs.find(({ id }) => id === tabId)?.title}
          </p>
        )}
      />
    </StrictMode>
  );
const tabRows = () => screen.queryAllByTestId('tab').map(row => row.textContent);
const treeRows = () => screen.queryAllByTestId('http-sidebar-row');
const row = (name: string) => screen.getByTitle(name);
const names = () =>
  treeRows().map(treeRow => treeRow.querySelector('[title][tabindex]')?.getAttribute('title'));
const close = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name: `Close ${name}` }));
const isShown = (id: string) => {
  const { sidebar } = getCollectionView(ID);
  const { collection } = useCollectionsStore.getState().open[ID];
  return sidebar !== undefined && isAllInSidebar(collection, sidebar, id);
};

beforeEach(() => {
  localStorage.clear();
  dropCollectionView(ID);
  vi.clearAllMocks();
  listTabs.mockReturnValue([]);
  const collection = [
    (c = emptyCollection()) => addFolder(c, { id: 'f', name: 'Users' }),
    (c = emptyCollection()) => addRequest(c, { id: 'r1', name: 'List', parentId: 'f' }),
    (c = emptyCollection()) => addRequest(c, { id: 'r2', name: 'Health' })
  ].reduce((c, edit) => edit(c), emptyCollection());
  useCollectionsStore.setState({ open: {}, problems: {} });
  showCollection(ID, {
    name: 'API',
    collection,
    saved: collection,
    baseText: '',
    stored: { updatedAt: '', content: '' },
    replaced: []
  });
});
afterEach(cleanup);

describe('the rows of a collection in the sidebar', () => {
  it('name the environment an item has of its own, also one that is gone', () => {
    useEnvironmentsStore.setState({
      hasLoaded: true,
      environments: [{ id: 'p', name: 'Live', environment: 'production' }] as never
    });
    editCollection(ID, c => ({
      ...c,
      items: c.items.map(item =>
        item.id === 'f' || item.id === 'r2'
          ? { ...item, environment: { environmentId: item.id === 'f' ? 'p' : 'gone' } }
          : item
      ) as typeof c.items
    }));
    showInSidebar(ID, WHOLE_COLLECTION);
    renderRows([own]);
    expect(row('Users').textContent).toContain('PROD');
    expect(row('Health').textContent).toContain('Not on this device');
    expect(row('List').textContent).not.toMatch(/PROD|environment/);
  });

  it('are its tabs, by short names, with the Requests tab first', () => {
    renderRows([requestTab('r2'), history, own]);
    expect(tabRows()).toEqual(['Requests', 'GETRequest r2', 'History']);
    act(() => editCollection(ID, c => editRequest(c, 'r2', r => ({ ...r, method: 'DELETE' }))));
    expect(tabRows()[1]).toBe('DELETERequest r2');
    expect(treeRows()).toEqual([]);
  });

  it('are the same for a shown request and an open one, but for the one that is looked at', () => {
    showInSidebar(ID, WHOLE_COLLECTION);
    renderRows([own, requestTab('r1')], 'tab-r1');
    expect(tabRows()).toEqual(['Requests']);
    expect(names()).toEqual(['Users', 'List', 'Health']);
    expect(row('List').getAttribute('aria-current')).toBe('true');
    expect(row('Health').getAttribute('aria-current')).toBeNull();
  });

  it('have an open request in its folder, and one in no folder as a plain tab', () => {
    renderRows([own, requestTab('r1'), requestTab('r2')]);
    expect(names()).toEqual(['Users', 'List']);
    expect(tabRows()).toEqual(['Requests', 'GETRequest r2']);
    fireEvent.click(row('Users'));
    expect(names()).toEqual(['Users']);
    expect(tabRows()).toEqual(['Requests', 'GETRequest r2']);
    // Opened from elsewhere, it is to be seen.
    act(() => openRequestTab(ID, 'r1'));
    expect(names()).toEqual(['Users', 'List']);
  });

  it('close a request: its tab, or its row when it has none', () => {
    showInSidebar(ID, WHOLE_COLLECTION);
    renderRows([own, requestTab('r1')]);
    close('List');
    expect(closeTabs).toHaveBeenCalledWith(['tab-r1']);
    // The user can still keep the tab.
    expect(names()).toContain('List');
    close('Health');
    expect(names()).toEqual(['Users', 'List']);
    expect(isShown(WHOLE_COLLECTION)).toBe(false);
    act(() => showInSidebar(ID, WHOLE_COLLECTION));
    expect(names()).toEqual(['Users', 'List', 'Health']);
    expect(isShown(WHOLE_COLLECTION)).toBe(true);
  });

  it('close a folder with the tabs of its requests', () => {
    listTabs.mockReturnValue([
      { tabId: 'tab-r1', payload: { collectionId: ID, requestId: 'r1' } },
      { tabId: 'tab-r2', payload: { collectionId: ID, requestId: 'r2' } }
    ]);
    showInSidebar(ID, WHOLE_COLLECTION);
    renderRows([own]);
    close('Users');
    expect(closeTabs).toHaveBeenCalledWith(['tab-r1']);
    expect(names()).toEqual(['Health']);
  });

  it('keep nothing for a request that is closed where no folder is shown', () => {
    hideRequest(ID, 'r1');
    expect(getCollectionView(ID).sidebar).toBeUndefined();
  });

  it('offer to hide a folder that is shown with the whole collection', () => {
    showInSidebar(ID, WHOLE_COLLECTION);
    expect(isShown('f')).toBe(true);
    renderRows([own]);
    fireEvent.contextMenu(row('Users'));
    expect(screen.queryByText('Show in Sidebar')).toBeNull();
    fireEvent.click(screen.getByText('Hide from Sidebar'));
    expect(names()).toEqual(['Health']);
    expect(isShown('f')).toBe(false);
  });

  it('open a request on one click', () => {
    showInSidebar(ID, WHOLE_COLLECTION);
    renderRows([own]);
    fireEvent.click(row('Health'));
    expect(openTab).toHaveBeenCalledWith(
      'http-request',
      { collectionId: ID, requestId: 'r2' },
      { title: 'Health' }
    );
  });

  it('drop a shown folder that was deleted', () => {
    showInSidebar(ID, 'f');
    renderRows([own]);
    act(() => editCollection(ID, collection => deleteItem(collection, 'f')));
    expect(treeRows()).toEqual([]);
  });
});

describe('closing a collection', () => {
  it('asks for its tabs at once, saves, and then drops the Requests tab', async () => {
    showInSidebar(ID, 'f');
    hostTabs.mockReturnValue([own, requestTab('r1'), history]);
    closeTabs.mockImplementation(() => void hostTabs.mockReturnValue([own]));
    await closeCollection(ID);
    expect(closeTabs.mock.calls).toEqual([[['tab-r1', 'tab-history']]]);
    expect(flushCollection).toHaveBeenCalledWith(ID);
    expect(dropTabs).toHaveBeenCalledWith(['tab-own']);
    // What was shown is closed too.
    expect(getCollectionView(ID).sidebar?.shownIds).toEqual([]);
  });

  it('stays open when a tab was opened while it was saved', async () => {
    hostTabs.mockReturnValue([own]);
    flushCollection.mockImplementationOnce(() => {
      hostTabs.mockReturnValue([own, requestTab('r1')]);
      return Promise.resolve();
    });
    await closeCollection(ID);
    expect(dropTabs).not.toHaveBeenCalled();
  });

  it('stays open when the user keeps a tab, or when it cannot be saved', async () => {
    hostTabs.mockReturnValue([own, requestTab('r1')]);
    closeTabs.mockImplementation(() => undefined);
    await closeCollection(ID);
    hostTabs.mockReturnValue([own]);
    flushCollection.mockRejectedValueOnce(new Error('disk full'));
    await closeCollection(ID);
    expect(alert.mock.calls[0][0].message).toContain('disk full');
    expect(dropTabs).not.toHaveBeenCalled();
  });
});
