// @vitest-environment happy-dom
import { StrictMode, Suspense } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('@host/renderer/tabs', () => ({
  dropTabs: vi.fn(),
  focusTab: vi.fn(),
  listTabs: vi.fn(() => []),
  openTab: vi.fn(() => 'new-tab'),
  renameTab: vi.fn(),
  updateTabPayload: vi.fn()
}));
vi.mock('@host/renderer/dialogs', () => ({
  confirmByName: vi.fn(),
  hostDialogs: { alert: vi.fn(() => Promise.resolve()), confirm: vi.fn(), prompt: vi.fn() }
}));
vi.mock('@host/renderer/schemaObjects', () => ({ confirmAndDropDatabase: vi.fn() }));
vi.mock('../mongo.api', () => ({ callMongo: vi.fn() }));

import { confirmByName, hostDialogs } from '@host/renderer/dialogs';
import type { OwnItemsContext } from '@host/renderer/explorerMenus';
import { confirmAndDropDatabase } from '@host/renderer/schemaObjects';
import { dropTabs, listTabs, openTab, renameTab, updateTabPayload } from '@host/renderer/tabs';
import type { MenuItem } from '@host/renderer/ui';
import { callMongo } from '../mongo.api';
import { mongoCollectionItems, mongoDatabaseItems } from './collectionMenus';
import { NewCollectionHost } from './NewCollectionHost';
import { closeNewCollection, openNewCollection } from './newCollection.store';

const refreshDatabase = vi.fn(() => Promise.resolve());

/** The menus read only these of the many things a menu is given. */
const depsOf = (config: object = {}) =>
  ({
    connectionId: 'c1',
    config: { id: 'c1', name: 'Shop', dialect: 'mongodb', ...config },
    refreshDatabase
  }) as unknown as OwnItemsContext['deps'];

const READ_ONLY = { mongoOptions: { readOnly: true } };

const collectionItems = (kind: 'table' | 'view' = 'table', config?: object) => {
  const context = { deps: depsOf(config), kind, database: 'shop', itemName: 'orders' };
  const { actions, changes } = mongoCollectionItems(context);
  return [...actions, ...changes];
};
const databaseItems = (database = 'shop', config?: object) =>
  mongoDatabaseItems({
    deps: depsOf(config),
    database,
    isReadOnly: false,
    readOnlySuffix: ''
  }).filter(({ divider }) => !divider);

async function pick(items: MenuItem[], label: string) {
  const item = items.find(other => other.label === label);
  if (!item) throw new Error(`No item ${label}`);
  await item.onClick?.();
}

/** One open tab of each kind on the collection, and a Documents tab on another. */
function openTabs() {
  const payload = { connectionId: 'c1', database: 'shop', collection: 'orders' };
  vi.mocked(listTabs).mockImplementation(
    kind =>
      [
        { tabId: `${kind}-1`, kind, payload },
        { tabId: `${kind}-2`, kind, payload: { ...payload, collection: 'other' } }
      ] as unknown as ReturnType<typeof listTabs>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listTabs).mockReturnValue([]);
  vi.mocked(callMongo).mockResolvedValue({ done: true } as never);
});
afterEach(() => {
  cleanup();
  closeNewCollection();
});

describe('the menu of a collection', () => {
  it('opens its schema, its indexes, its pipeline builder and its changes', async () => {
    const payload = { connectionId: 'c1', database: 'shop', collection: 'orders' };
    const at = { connectionId: 'c1', database: 'shop' };
    await pick(collectionItems(), 'Schema');
    expect(openTab).toHaveBeenCalledWith('mongo-schema', payload, {
      title: 'Schema: orders',
      ...at
    });
    await pick(collectionItems(), 'Indexes');
    expect(openTab).toHaveBeenCalledWith('mongo-indexes', payload, {
      title: 'Indexes: orders',
      ...at
    });
    await pick(collectionItems(), 'Pipeline');
    expect(openTab).toHaveBeenCalledWith('mongo-pipeline', payload, {
      title: 'Pipeline: orders',
      ...at
    });
    await pick(collectionItems(), 'Watch Changes');
    expect(openTab).toHaveBeenCalledWith('mongo-changes', payload, {
      title: 'Changes: orders',
      ...at
    });
  });

  it('drops it by its name, and closes its tabs', async () => {
    openTabs();
    vi.mocked(confirmByName).mockResolvedValueOnce(false);
    await pick(collectionItems(), 'Drop Collection');
    expect(callMongo).not.toHaveBeenCalled();

    vi.mocked(confirmByName).mockResolvedValueOnce(true);
    await pick(collectionItems('table', { environment: 'production' }), 'Drop Collection');
    expect(vi.mocked(confirmByName).mock.lastCall?.[0]).toMatchObject({
      title: 'Drop Collection on Production',
      name: 'orders',
      qualifiedName: 'shop.orders'
    });
    expect(callMongo).toHaveBeenCalledWith('c1', 'mongo.dropCollection', {
      database: 'shop',
      collection: 'orders'
    });
    expect(dropTabs).toHaveBeenCalledWith([
      'mongo-documents-1',
      'mongo-schema-1',
      'mongo-indexes-1',
      'mongo-pipeline-1',
      'mongo-changes-1',
      'mongo-explain-1'
    ]);
    expect(refreshDatabase).toHaveBeenCalledWith('shop');
  });

  it('renames it, and its tabs follow', async () => {
    openTabs();
    vi.mocked(hostDialogs.prompt).mockResolvedValueOnce(' sales ');
    await pick(collectionItems(), 'Rename Collection…');
    expect(callMongo).toHaveBeenCalledWith('c1', 'mongo.renameCollection', {
      database: 'shop',
      collection: 'orders',
      newName: 'sales'
    });
    expect(vi.mocked(renameTab).mock.calls).toEqual([
      ['mongo-documents-1', 'sales'],
      ['mongo-schema-1', 'Schema: sales'],
      ['mongo-indexes-1', 'Indexes: sales'],
      ['mongo-pipeline-1', 'Pipeline: sales'],
      ['mongo-changes-1', 'Changes: sales'],
      ['mongo-explain-1', 'Explain: sales']
    ]);
    // The query of an Explain tab names the collection too.
    const change = vi.mocked(updateTabPayload).mock.calls.at(-1)?.[2];
    const query = { kind: 'find', collection: 'orders' };
    expect(change?.({ collection: 'orders', query } as never)).toEqual({
      collection: 'sales',
      query: { kind: 'find', collection: 'sales' }
    });
    expect(refreshDatabase).toHaveBeenCalled();
  });

  it('changes no tab when the server refuses', async () => {
    openTabs();
    vi.mocked(hostDialogs.prompt).mockResolvedValueOnce('taken');
    vi.mocked(callMongo).mockRejectedValueOnce(new Error('target namespace exists'));
    await pick(collectionItems(), 'Rename Collection…');
    expect(hostDialogs.alert).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('namespace exists') as string })
    );
    expect(renameTab).not.toHaveBeenCalled();
    expect(refreshDatabase).not.toHaveBeenCalled();
  });

  it('has no indexes and no rename for a view, whose drop loses no data', async () => {
    expect(collectionItems('view').map(({ label }) => label)).toEqual([
      'Schema',
      'Pipeline',
      'Drop View'
    ]);
    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(true);
    await pick(collectionItems('view'), 'Drop View');
    expect(confirmByName).not.toHaveBeenCalled();
    expect(callMongo).toHaveBeenCalled();
  });

  it('changes nothing on a read-only connection', () => {
    const disabled = collectionItems('table', READ_ONLY).filter(item => item.disabled);
    expect(disabled.map(({ label }) => label)).toEqual([
      'Rename Collection… (This connection is read-only)',
      'Drop Collection (This connection is read-only)'
    ]);
    const enabled = databaseItems('shop', READ_ONLY).filter(item => !item.disabled);
    expect(enabled.map(({ label }) => label)).toEqual([
      'Topology',
      'Watch Changes',
      'Insights',
      'Logs & Queries'
    ]);
  });
});

describe('the menu of a database', () => {
  it('watches the changes of all its collections', async () => {
    await pick(databaseItems(), 'Watch Changes');
    const at = { connectionId: 'c1', database: 'shop' };
    expect(openTab).toHaveBeenCalledWith('mongo-changes', at, { title: 'Changes: shop', ...at });
  });

  it('drops it with the question the app asks, but not one of the server', async () => {
    await pick(databaseItems(), 'Drop Database');
    expect(confirmAndDropDatabase).toHaveBeenCalledWith('c1', 'shop');
    const labels = databaseItems('admin').map(({ label }) => label);
    expect(labels).toEqual([
      'Topology',
      'Insights',
      'Logs & Queries',
      'New Collection…',
      'Import into New Collection…'
    ]);
  });

  it('opens the New Collection dialog, which creates and refreshes', async () => {
    render(
      <StrictMode>
        <Suspense fallback={null}>
          <NewCollectionHost />
        </Suspense>
      </StrictMode>
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    await pick(databaseItems(), 'New Collection…');
    // The dialog's module is loaded when it first opens.
    const dialog = within(await screen.findByRole('dialog', undefined, { timeout: 10_000 }));
    const type = (field: string, value: string) =>
      fireEvent.change(dialog.getByTestId(`mongo-collection-${field}`), { target: { value } });

    fireEvent.click(dialog.getByRole('radio', { name: 'View' }));
    type('name', 'open_orders');
    type('source', 'orders');
    type('pipeline', '[{ $merge: "x" }]');
    fireEvent.click(dialog.getByTestId('mongo-collection-create'));
    expect(callMongo).not.toHaveBeenCalled();
    expect(dialog.getByText(/\$merge/, { selector: 'span, p' })).toBeTruthy();

    type('pipeline', '[]');
    fireEvent.click(dialog.getByTestId('mongo-collection-create'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(vi.mocked(callMongo).mock.calls[0].slice(0, 3)).toEqual([
      'c1',
      'mongo.createCollection',
      {
        database: 'shop',
        collection: 'open_orders',
        definition: { kind: 'view', source: 'orders', pipelineEjson: '[]' }
      }
    ]);
    expect(refreshDatabase).toHaveBeenCalledWith('shop');
  });

  it('offers only the fields of a view for a pipeline that is saved as one', async () => {
    render(
      <Suspense fallback={null}>
        <NewCollectionHost />
      </Suspense>
    );
    act(() =>
      openNewCollection({
        connectionId: 'c1',
        database: 'shop',
        view: { source: 'orders', pipeline: '[{ $match: {} }]' },
        onCreated: () => Promise.resolve()
      })
    );
    const dialog = within(await screen.findByRole('dialog', undefined, { timeout: 10_000 }));
    expect(dialog.getByText('Save as View in shop')).toBeTruthy();
    expect(dialog.queryAllByRole('radio')).toEqual([]);
    expect(dialog.queryByText(/^For a new database/)).toBeNull();
    expect(dialog.getByTestId<HTMLInputElement>('mongo-collection-source').value).toBe('orders');
    expect(dialog.getByTestId('mongo-collection-pipeline')).toBeTruthy();
  });

  it('says how to start a new database, and keeps a long error inside the dialog', async () => {
    render(
      <Suspense fallback={null}>
        <NewCollectionHost />
      </Suspense>
    );
    await pick(databaseItems(), 'New Collection…');
    const dialog = within(await screen.findByRole('dialog', undefined, { timeout: 10_000 }));
    expect(dialog.getByText(/^For a new database, name it in the connection/)).toBeTruthy();

    const name = 'n'.repeat(300);
    vi.mocked(callMongo).mockRejectedValueOnce(new Error(`Invalid collection name: ${name}`));
    fireEvent.change(dialog.getByTestId('mongo-collection-name'), { target: { value: name } });
    fireEvent.click(dialog.getByTestId('mongo-collection-create'));
    expect((await dialog.findByRole('alert')).className).toContain('wrap-anywhere');
  });
});
