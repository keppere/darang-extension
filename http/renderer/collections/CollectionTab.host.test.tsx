// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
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
vi.mock('@host/renderer/uiState', () => ({ hostDialogs: { confirm, prompt } }));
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

import type * as HostUi from '@host/renderer/ui';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import { emptyCollection } from '@ext/http/shared/collectionDocument';
import { addFolder, addRequest, findRequest } from '@ext/http/shared/collectionEdits';
import { RequestTab } from '../request/RequestTab';
import { useEnvironmentsStore } from '../environments.store';
import { CollectionTab } from './CollectionTab';
import {
  editCollection,
  getOpenCollection,
  showCollection,
  useCollectionsStore
} from './collections.store';
import { chooseEnvironment, dropCollectionView } from './collectionViews.store';

const ID = 'doc-1';

function show(collection: HttpCollection): void {
  showCollection(ID, {
    name: 'API',
    collection,
    saved: collection,
    baseText: '',
    updatedAt: '',
    replacedAt: []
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
      <CollectionTab payload={{ docId: ID }} isActive />
    </StrictMode>
  );
const rowNames = () => screen.queryAllByRole('treeitem').map(row => row.dataset.itemName);
const row = (name: string) =>
  screen.getAllByRole('treeitem').find(({ dataset }) => dataset.itemName === name)!;
const press = (key: string, options = {}) =>
  fireEvent.keyDown(screen.getByRole('tree'), { key, ...options });
const nameField = () => screen.getByLabelText<HTMLInputElement>('Request name');

beforeEach(() => {
  localStorage.clear();
  dropCollectionView(ID);
  confirm.mockReset();
  prompt.mockReset();
  useEnvironmentsStore.setState({ environments: [] });
  useCollectionsStore.setState({ open: {}, problems: {} });
});
afterEach(cleanup);

describe('the collection tab', () => {
  it('adds a request beside or in what is selected, and opens it', () => {
    show(emptyCollection());
    renderTab();
    expect(screen.getByText('Add a request to start.')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
    fireEvent.click(screen.getByRole('button', { name: 'New request' }));
    fireEvent.click(screen.getByRole('button', { name: 'New request' }));
    expect(rowNames()).toEqual(['New folder', 'New request', 'New request 2']);
    expect(row('New request 2').getAttribute('aria-level')).toBe('2');
    expect(nameField().value).toBe('New request 2');
  });

  it('closes and opens a folder, and keeps the request on the right meanwhile', () => {
    show(sample());
    renderTab();
    fireEvent.click(row('Health'));
    fireEvent.click(row('Users'));
    expect(rowNames()).toEqual(['Users', 'Health']);
    expect(nameField().value).toBe('Health');
    fireEvent.click(row('Users'));
    expect(rowNames()).toEqual(['Users', 'List', 'Health']);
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
    expect(nameField().value).toBe('Health');
    press('ArrowRight', { altKey: true });
    expect(row('Health').getAttribute('aria-level')).toBe('2');
    prompt.mockResolvedValue('Ping');
    press('F2');
    await vi.waitFor(() => expect(rowNames()).toEqual(['Users', 'List', 'Ping']));
    press('Home');
    confirm.mockResolvedValue(true);
    press('Delete');
    await vi.waitFor(() => expect(rowNames()).toEqual([]));
    expect(confirm.mock.calls[0][0].message).toContain('the 2 items');
  });

  it('deletes nothing without a yes', async () => {
    show(sample());
    renderTab();
    press('Home');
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
    expect(row('Health').getAttribute('aria-level')).toBe('2');
  });

  it('shows the environment chosen on this device, and none when it is gone', () => {
    show(sample());
    useEnvironmentsStore.setState({ environments: [{ id: 'e1', name: 'Staging' } as never] });
    renderTab();
    const picker = screen.getByTestId('http-environment-picker');
    expect(picker.textContent).toContain('No environment');
    act(() => chooseEnvironment(ID, 'e1'));
    expect(picker.textContent).toContain('Staging');
    act(() => useEnvironmentsStore.setState({ environments: [] }));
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

    const [name, otherName] = screen.getAllByLabelText<HTMLInputElement>('Request name');
    fireEvent.change(name, { target: { value: 'All users' } });
    expect(otherName.value).toBe('List');
    fireEvent.blur(name);
    expect(otherName.value).toBe('All users');
    expect(findRequest(getOpenCollection(ID)!.collection, 'r1')?.request.url).toBe('/users');

    act(() => editCollection(ID, () => emptyCollection()));
    expect(screen.getAllByTestId('http-request-gone')).toHaveLength(2);
  });
});
