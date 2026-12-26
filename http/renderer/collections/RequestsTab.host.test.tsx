// @vitest-environment happy-dom
import { StrictMode } from 'react';
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  within
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // The host's stores read the bridge when they load; nothing here calls it.
  const handler: ProxyHandler<() => void> = {
    get: (_target, name) => (name === 'then' ? undefined : new Proxy(() => undefined, handler)),
    apply: () => Promise.resolve(null)
  };
  Object.assign(window, { electron: new Proxy(() => undefined, handler) });
});

const { confirm, prompt } = vi.hoisted(() => ({ confirm: vi.fn(), prompt: vi.fn() }));
vi.mock('@host/renderer/uiState', async importOriginal => ({
  ...(await importOriginal<typeof UiState>()),
  hostDialogs: { confirm, prompt }
}));
// These ask main, which is not here.
vi.mock('../request/checks/useCaptured', () => ({ useCaptured: () => [] }));
vi.mock('../request/usePreview', () => ({ usePreview: () => undefined }));
// happy-dom cannot draw the editor of the notes.
vi.mock('@host/renderer/textEditor', () => ({ TextBox: () => null }));
// happy-dom has no layout, so the virtual list would draw no rows.
vi.mock('@host/renderer/ui', async importOriginal => ({
  ...(await importOriginal<typeof HostUi>()),
  VirtualTree: ({ rows, renderRow, emptyState }: Parameters<typeof HostUi.VirtualTree>[0]) => (
    <div>
      {rows.length === 0
        ? emptyState
        : rows.map((row, i) => <div key={i}>{renderRow(row, i)}</div>)}
    </div>
  )
}));

const { collectionSize } = vi.hoisted(() => ({ collectionSize: vi.fn() }));
vi.mock('@ext/http/shared/collectionDocument', async importOriginal => {
  const original = await importOriginal<typeof CollectionDocument>();
  collectionSize.mockImplementation(original.collectionSize);
  return { ...original, collectionSize };
});

import type * as CollectionDocument from '@ext/http/shared/collectionDocument';
import { dropTabs, listTabs } from '@host/renderer/tabs';
import { registerTabKind } from '@host/renderer/tabKinds';
import type * as HostUi from '@host/renderer/ui';
import type * as UiState from '@host/renderer/uiState';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import { emptyCollection } from '@ext/http/shared/collectionDocument';
import { addFolder, addRequest, editRequest, findRequest } from '@ext/http/shared/collectionEdits';
import { RequestTab } from '../request/RequestTab';
import { useEnvironmentsStore } from '../environments.store';
import { changeHeaders, changeValues, dropHeldCredentials } from '../request/heldCredentials.store';
import { RequestsTab } from './RequestsTab';
import { REQUEST_TAB } from './collectionTabs';
import {
  editCollection,
  getOpenCollection,
  showCollection,
  useCollectionsStore
} from './collections.store';
import { chooseEnvironment, dropCollectionView, getCollectionView } from './collectionViews.store';

registerTabKind({
  id: REQUEST_TAB,
  title: 'Request',
  component: vi.fn() as never,
  icon: () => null,
  persisted: true
});

const ID = 'doc-1';

function show(collection: HttpCollection): void {
  showCollection(ID, {
    name: 'API',
    collection,
    saved: collection,
    baseText: '',
    stored: { updatedAt: '', content: '' },
    replaced: []
  });
}

const sample = () => {
  let collection = addFolder(emptyCollection(), { id: 'f', name: 'Users' });
  collection = addRequest(collection, { id: 'r1', name: 'List', parentId: 'f' });
  return addRequest(collection, { id: 'r2', name: 'Health' });
};

const renderTab = () =>
  render(
    <StrictMode>
      <RequestsTab payload={{ docId: ID }} isActive />
    </StrictMode>
  );
const rowNames = () => screen.queryAllByTestId('http-tree-row').map(row => row.dataset.itemName);
const root = () => screen.getByTestId('http-tree-root');
const detailsTitle = () =>
  within(screen.getByTestId('http-request-details')).getByRole('heading').textContent;
const openRequests = () => listTabs(REQUEST_TAB).map(({ payload }) => payload.requestId);
const row = (name: string) =>
  screen.getAllByRole('treeitem').find(({ dataset }) => dataset.itemName === name)!;
const press = (key: string, options = {}) =>
  fireEvent.keyDown(screen.getByRole('tree'), { key, ...options });

beforeEach(() => {
  localStorage.clear();
  dropCollectionView(ID);
  dropHeldCredentials(ID);
  confirm.mockReset();
  prompt.mockReset();
  useEnvironmentsStore.setState({ environments: [] });
  useCollectionsStore.setState({ open: {}, problems: {} });
});
afterEach(() => {
  cleanup();
  dropTabs(listTabs(REQUEST_TAB).map(({ tabId }) => tabId));
});

describe('the Requests tab', () => {
  it('adds a request beside or in what is selected, and opens it', () => {
    show(emptyCollection());
    renderTab();
    expect(screen.getByText('No requests yet.')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
    fireEvent.click(screen.getByRole('button', { name: 'New request' }));
    fireEvent.click(screen.getByRole('button', { name: 'New request' }));
    expect(rowNames()).toEqual(['New folder', 'New request', 'New request 2']);
    expect(row('New request 2').getAttribute('aria-level')).toBe('3');
    expect(detailsTitle()).toBe('New request 2');
    expect(openRequests()).toHaveLength(2);
  });

  it('shows what a request holds, without what was typed into it as a password', () => {
    useEnvironmentsStore.setState({
      environments: [
        { id: 'e1', name: 'Staging', variables: [], secrets: [] },
        { id: 'p', name: 'Live', environment: 'production', variables: [], secrets: [] }
      ] as never
    });
    const field = (name: string, value: string, enabled = true) => ({
      id: name,
      name,
      value,
      enabled
    });
    const health = editRequest(sample(), 'r2', request => ({
      ...request,
      url: 'https://a.example/h?api_key=typed1',
      params: [field('page', '{{page}}'), field('old', '1', false)],
      headers: [field('Authorization', 'Bearer typed2')],
      body: { kind: 'json', text: '{"password":"typed3","name":"Ann"}' }
    }));
    show({
      ...health,
      items: health.items.map(item =>
        item.kind === 'unsupported'
          ? item
          : { ...item, environment: { environmentId: item.id === 'f' ? 'p' : 'e1' } }
      )
    });
    renderTab();
    fireEvent.click(row('Health'));
    const details = screen.getByTestId('http-request-details');
    const part = (name: string) => within(within(details).getByRole('region', { name }));
    expect(part('Params').getByText('{{page}}')).toBeDefined();
    expect(part('Params').getByTitle('Off: it is not sent').textContent).toBe('old1');
    expect(part('Headers').getByText('Authorization')).toBeDefined();
    expect(part('Body').getByText(/"Ann"/)).toBeDefined();
    expect(within(details).queryByRole('region', { name: 'Checks' })).toBeNull();
    expect(details.textContent).not.toMatch(/typed\d/);
    // Each row of the tree says which environment its item names itself.
    expect(within(row('Health')).getByTitle('Environment: Staging').textContent).toBe('Staging');
    expect(within(row('Users')).getByTitle('Environment: Live').textContent).toBe('PROD');
  });

  it('says that a typed credential is held back, and never what it is', () => {
    show(
      editRequest(sample(), 'r2', request => ({
        ...request,
        headers: [
          { id: 'h', name: 'Authorization', value: '' },
          { id: 'e', name: 'X-Empty', value: '' }
        ]
      }))
    );
    changeHeaders(ID, 'r2', [
      { id: 'h', name: 'Authorization', value: 'Bearer typed1' },
      { id: 'e', name: 'X-Empty', value: '' }
    ]);
    changeValues(ID, 'r2', [{ id: 'v', name: 'apiToken', value: 'typed2' }]);
    renderTab();
    fireEvent.click(row('Health'));
    const details = screen.getByTestId('http-request-details');
    const part = (name: string) => within(details).getByRole('region', { name }).textContent;
    const note = 'A value was typed here. It is not saved in the collection.';
    expect(part('Headers')).toBe(`HeadersAuthorization${note}X-Empty`);
    expect(part('Values')).toBe(`ValuesapiToken${note}`);
    expect(details.textContent).not.toContain('typed1');
    expect(details.textContent).not.toContain('typed2');
  });

  it('shows the collection first, and the settings of what is clicked beside the tree', () => {
    show(sample());
    renderTab();
    expect(root().textContent).toBe('API');
    expect(root().getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('http-environment-picker')).toBeDefined();
    fireEvent.click(row('Users'));
    expect(rowNames()).toEqual(['Users', 'Health']);
    expect(screen.getByLabelText<HTMLInputElement>('Folder name').value).toBe('Users');
    fireEvent.click(row('Users'));
    expect(rowNames()).toEqual(['Users', 'List', 'Health']);
    fireEvent.click(root());
    expect(screen.getByTestId('http-environment-picker')).toBeDefined();
  });

  it('shows a request without a way to change or send it, and opens it on a double click or Enter', () => {
    show(sample());
    renderTab();
    fireEvent.click(row('Health'));
    expect(detailsTitle()).toBe('Health');
    const details = within(screen.getByTestId('http-request-details'));
    expect(details.queryByRole('textbox')).toBeNull();
    expect(details.getAllByRole('button').map(button => button.textContent)).toEqual(['Open']);
    expect(openRequests()).toEqual([]);
    fireEvent.doubleClick(row('Health'));
    expect(openRequests()).toEqual(['r2']);
    fireEvent.click(row('List'));
    press('Enter');
    expect(openRequests()).toEqual(['r2', 'r1']);
  });

  it('shows the URL with its parameters while it cannot be filled in', () => {
    const params = [{ id: 'p', name: 'page', value: '2' }];
    show(editRequest(sample(), 'r2', request => ({ ...request, url: '/health', params })));
    renderTab();
    fireEvent.click(row('Health'));
    expect(screen.getByTestId('http-details-url').textContent).toBe('/health?page=2');
  });

  it('shows a folder, or all of it, in the sidebar', () => {
    show(sample());
    renderTab();
    fireEvent.click(screen.getByRole('button', { name: 'Show Users in the sidebar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show API in the sidebar' }));
    expect(getCollectionView(ID).sidebar?.shownIds).toEqual(['f', '']);
    // Neither click was one on the row.
    expect(rowNames()).toEqual(['Users', 'List', 'Health']);
    fireEvent.click(screen.getByRole('button', { name: 'Show Users in the sidebar' }));
    expect(getCollectionView(ID).sidebar?.shownIds).toEqual(['']);
  });

  it('shows the scripts an import kept with it', () => {
    const importedScripts = [{ listen: 'prerequest', text: 'forAll()' }];
    show({ ...sample(), importedScripts } as HttpCollection);
    renderTab();
    expect(screen.getByTestId('http-imported-scripts').textContent).toContain('forAll()');
  });

  it('searches', () => {
    show(sample());
    renderTab();
    fireEvent.change(screen.getByPlaceholderText('Search requests'), { target: { value: 'list' } });
    expect(rowNames()).toEqual(['Users', 'List']);
  });

  it('is walked and changed from the keyboard', async () => {
    show(sample());
    renderTab();
    press('End');
    expect(detailsTitle()).toBe('Health');
    press('ArrowRight', { altKey: true });
    expect(row('Health').getAttribute('aria-level')).toBe('3');
    prompt.mockResolvedValue('Ping');
    press('F2');
    await vi.waitFor(() => expect(rowNames()).toEqual(['Users', 'List', 'Ping']));
    press('Home');
    press('ArrowDown');
    confirm.mockResolvedValue(true);
    press('Delete');
    await vi.waitFor(() => expect(rowNames()).toEqual([]));
    expect(confirm.mock.calls[0][0].message).toContain('the 2 items');
  });

  it('deletes nothing without a yes', async () => {
    show(sample());
    renderTab();
    press('Home');
    press('ArrowDown');
    confirm.mockResolvedValue(false);
    press('Delete');
    await vi.waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(rowNames()).toHaveLength(3);
  });

  it('moves what is dragged into a folder', () => {
    show(sample());
    renderTab();
    const dataTransfer = { setData: vi.fn(), effectAllowed: '' };
    fireEvent.dragStart(row('Health'), { dataTransfer });
    const users = row('Users');
    users.getBoundingClientRect = () => ({ top: 0, height: 28 }) as DOMRect;
    fireEvent.dragOver(users, { dataTransfer, clientY: 14 });
    fireEvent.drop(users, { dataTransfer, clientY: 14 });
    expect(row('Health').getAttribute('aria-level')).toBe('3');
  });

  describe('a drag', () => {
    const dataTransfer = { setData: vi.fn(), effectAllowed: '' };
    /** Holds what is dragged over a row, at a point down it from 0 to 1. */
    const dragOver = (name: string, at: number) => {
      const over = row(name);
      over.getBoundingClientRect = () => ({ top: 0, height: 100 }) as DOMRect;
      fireAt(over, 'dragOver', at * 100);
    };
    /** happy-dom leaves the pointer's place, and where it goes, out of its drag events. */
    const fireAt = (target: HTMLElement, type: 'dragOver' | 'drop', clientY: number) => {
      const event = createEvent[type](target, { dataTransfer });
      Object.defineProperty(event, 'clientY', { value: clientY });
      fireEvent(target, event);
    };
    const leaveFor = (relatedTarget: HTMLElement) => {
      const event = createEvent.dragLeave(screen.getByRole('tree'));
      Object.defineProperty(event, 'relatedTarget', { value: relatedTarget });
      fireEvent(screen.getByRole('tree'), event);
    };
    const markOf = (name: string) =>
      ['border-t-accent', 'border-b-accent'].find(mark => row(name).classList.contains(mark));

    beforeEach(() => {
      show(sample());
      renderTab();
      fireEvent.dragStart(row('Health'), { dataTransfer });
    });

    it('marks no place on the row it started from', () => {
      dragOver('Health', 0.2);
      expect(markOf('Health')).toBeUndefined();
      dragOver('Health', 0.8);
      expect(markOf('Health')).toBeUndefined();
    });

    it('marks nothing once it left the tree', () => {
      dragOver('Users', 0.1);
      expect(markOf('Users')).toBe('border-t-accent');
      leaveFor(row('List'));
      expect(markOf('Users')).toBe('border-t-accent');
      leaveFor(document.body);
      expect(markOf('Users')).toBeUndefined();
    });

    it('is over when the pointer moves again, though its row is out of sight', () => {
      fireEvent.change(screen.getByPlaceholderText('Search requests'), {
        target: { value: 'list' }
      });
      dragOver('Users', 0.1);
      expect(markOf('Users')).toBe('border-t-accent');
      fireEvent.pointerMove(document.body);
      expect(markOf('Users')).toBeUndefined();
      dragOver('Users', 0.1);
      expect(markOf('Users')).toBeUndefined();
      fireAt(row('Users'), 'drop', 10);
      fireEvent.change(screen.getByPlaceholderText('Search requests'), { target: { value: '' } });
      expect(rowNames()).toEqual(['Users', 'List', 'Health']);
    });
  });

  it('keeps what is done in its menu to the menu', async () => {
    show(sample());
    renderTab();
    fireEvent.click(row('Health'));
    press('F10', { shiftKey: true });
    const item = await screen.findByText('Duplicate');
    fireEvent.keyDown(item, { key: 'Home' });
    expect(row('Health').getAttribute('aria-selected')).toBe('true');
    fireEvent.contextMenu(item);
    expect(screen.getByText('Duplicate')).toBeDefined();
  });

  it('counts the size of the collection once per saved text, not per edit', () => {
    show(sample());
    render(
      <StrictMode>
        <RequestTab payload={{ collectionId: ID, requestId: 'r2' }} />
      </StrictMode>
    );
    collectionSize.mockClear();
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: '/a' } });
    expect(collectionSize).not.toHaveBeenCalled();
  });

  it('shows the environment chosen on this device, and says when it is gone', () => {
    show(sample());
    useEnvironmentsStore.setState({
      environments: [{ id: 'e1', name: 'Staging', variables: [], secrets: [] } as never]
    });
    renderTab();
    const picker = screen.getByTestId('http-environment-picker');
    expect(picker.textContent).toContain('No environment');
    act(() => chooseEnvironment(ID, 'e1'));
    expect(picker.textContent).toContain('Staging');
    act(() => useEnvironmentsStore.setState({ environments: [], hasLoaded: false }));
    expect(picker.textContent).toContain('…');
    // A send would be refused, which "No environment" does not explain.
    act(() => useEnvironmentsStore.setState({ hasLoaded: true }));
    expect(picker.textContent).toContain('Not on this device');
    act(() => chooseEnvironment(ID, undefined));
    expect(picker.textContent).toContain('No environment');
  });

  it('says why a collection cannot be shown, and that a save failed', () => {
    useCollectionsStore.setState({ problems: { [ID]: 'It is damaged.' } });
    const { unmount } = renderTab();
    expect(screen.getByRole('alert').textContent).toContain('It is damaged.');
    unmount();
    show(sample());
    useCollectionsStore.setState(({ open }) => ({
      open: { [ID]: { ...open[ID], saveError: 'disk full' } }
    }));
    renderTab();
    expect(within(screen.getByRole('status')).getByText('disk full')).toBeDefined();
  });
});

describe('one request in two tabs', () => {
  it('stays in step, and says when it is gone', () => {
    show(sample());
    render(
      <StrictMode>
        <RequestTab payload={{ collectionId: ID, requestId: 'r1' }} />
        <RequestTab payload={{ collectionId: ID, requestId: 'r1' }} />
      </StrictMode>
    );
    const [one, two] = screen.getAllByLabelText<HTMLInputElement>('URL');
    fireEvent.change(one, { target: { value: '/users' } });
    expect(two.value).toBe('/users');

    const otherName = () => screen.getAllByTestId('http-request-name').at(-1)?.textContent;
    fireEvent.doubleClick(screen.getAllByTestId('http-request-name')[0]);
    const name = screen.getByLabelText<HTMLInputElement>('Request name');
    fireEvent.change(name, { target: { value: 'All users' } });
    expect(otherName()).toBe('List');
    fireEvent.blur(name);
    expect(otherName()).toBe('All users');
    expect(findRequest(getOpenCollection(ID)!.collection, 'r1')?.request.url).toBe('/users');

    act(() => editCollection(ID, () => emptyCollection()));
    expect(screen.getAllByTestId('http-request-gone')).toHaveLength(2);
  });
});
