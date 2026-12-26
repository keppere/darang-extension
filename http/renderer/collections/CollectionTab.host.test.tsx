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

const { collectionSize } = vi.hoisted(() => ({ collectionSize: vi.fn() }));
vi.mock('@ext/http/shared/collectionDocument', async importOriginal => {
  const original = await importOriginal<typeof CollectionDocument>();
  collectionSize.mockImplementation(original.collectionSize);
  return { ...original, collectionSize };
});

import type * as CollectionDocument from '@ext/http/shared/collectionDocument';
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

  it('shows the scripts an import kept with it', () => {
    const importedScripts = [{ listen: 'prerequest', text: 'forAll()' }];
    show({ ...sample(), importedScripts } as HttpCollection);
    renderTab();
    fireEvent.click(screen.getByRole('button', { name: 'Collection settings' }));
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
    renderTab();
    fireEvent.click(row('Health'));
    collectionSize.mockClear();
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: '/a' } });
    expect(collectionSize).not.toHaveBeenCalled();
  });

  it('shows the environment chosen on this device, and says when it is gone', () => {
    show(sample());
    useEnvironmentsStore.setState({ environments: [{ id: 'e1', name: 'Staging' } as never] });
    renderTab();
    const picker = screen.getByTestId('http-environment-picker');
    expect(picker.textContent).toContain('No environment');
    act(() => chooseEnvironment(ID, 'e1'));
    expect(picker.textContent).toContain('Staging');
    act(() => useEnvironmentsStore.setState({ environments: [], hasLoaded: false }));
    expect(picker.textContent).toContain('No environment');
    // A send would be refused, which "No environment" does not explain.
    act(() => useEnvironmentsStore.setState({ hasLoaded: true }));
    expect(picker.textContent).toContain('Deleted environment');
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
