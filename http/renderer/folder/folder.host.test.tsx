// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudDocument } from '@shared/types/document.types';
import type { FolderPick, FolderPlan } from '@ext/http/shared/folder/folder.types';

const { http, createDocument, updateDocument, alert, confirm } = vi.hoisted(() => ({
  http: {
    listFolderLinks: vi.fn(),
    pickFolder: vi.fn(),
    connectFolder: vi.fn(),
    disconnectFolder: vi.fn(async () => undefined),
    planFolder: vi.fn(),
    writeFolder: vi.fn(async () => undefined),
    takeFolder: vi.fn(),
    folderTaken: vi.fn(async () => undefined)
  },
  createDocument: vi.fn(),
  updateDocument: vi.fn(),
  alert: vi.fn(async (_options: { title: string; message: string }) => undefined),
  confirm: vi.fn(async (_options: { message: string }) => true)
}));
vi.mock('../http.api', () => ({ httpApi: http }));
vi.mock('@host/renderer/dialogs', () => ({ hostDialogs: { alert, confirm } }));
vi.mock('@renderer/bridge/api', () => ({
  api: { sync: { createDocument, updateDocument, loadTabs: () => Promise.resolve(null) } },
  invoke: (answer: unknown) => Promise.resolve(answer)
}));

import { getCloudSyncState } from '@host/renderer/cloudDocuments';
import { registerTabKind } from '@host/renderer/tabKinds';
import { listTabs } from '@host/renderer/tabs';
import { resetDocuments, setStoredDocuments } from '@host/renderer/testing/documents';
import { emptyCollection, serializeCollection } from '@ext/http/shared/collectionDocument';
import { addRequest, editRequest, findRequest } from '@ext/http/shared/collectionEdits';
import {
  editCollection,
  getOpenCollection,
  showCollection,
  useCollectionsStore
} from '../collections/collections.store';
import {
  connectToFolder,
  disconnectFolder,
  openFolderPlan,
  openFromFolder,
  useFolderStore
} from './folder.store';
import { FolderDialogHost } from './FolderDialogHost';
import { collectionFolderItems, folderFileActions } from './folderMenu';

for (const id of ['http-collection', 'http-request'] as const) {
  registerTabKind({
    id,
    title: 'c',
    component: vi.fn() as never,
    icon: () => null,
    persisted: true
  });
}

const ID = 'doc-1';
const PATH = '/work/api';
const shop = addRequest(emptyCollection(), { id: 'r1', name: 'One' });
const shopText = serializeCollection(shop);
const theirs = serializeCollection(
  editRequest(shop, 'r1', request => ({ ...request, url: 'https://theirs' }))
);

const documentOf = (id: string, content: string, name = 'API'): CloudDocument => ({
  id,
  userId: 'u',
  name,
  type: 'http-collection',
  content,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z'
});

type Plan = FolderPlan & { kind: 'plan' };
const planOf = (parts: Partial<Plan> = {}): Plan => ({
  kind: 'plan',
  planId: 'p1',
  name: 'API',
  changes: [{ change: 'added', label: 'One', file: 'One.yaml' }],
  changeCount: 1,
  conflicts: [],
  secrets: [],
  leftAlone: [],
  leftAloneCount: 0,
  notes: [],
  pendingCount: 0,
  ...parts
});
const pick = (parts: Partial<FolderPick> = {}): FolderPick => ({
  pickId: 'k1',
  path: PATH,
  holds: 'nothing',
  examples: [],
  ...parts
});

const show = () =>
  showCollection(ID, {
    name: 'API',
    collection: shop,
    saved: shop,
    baseText: shopText,
    stored: { updatedAt: '', content: '' },
    replaced: []
  });
const renderHost = () =>
  render(
    <StrictMode>
      <FolderDialogHost />
    </StrictMode>
  );
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const press = (name: string) => act(async () => void fireEvent.click(button(name)));

async function open(plan: FolderPlan, direction: 'write' | 'read'): Promise<void> {
  http.planFolder.mockResolvedValue(plan);
  renderHost();
  await waitFor(() => expect(useFolderStore.getState().links).toHaveProperty(ID));
  await act(() => openFolderPlan(ID, direction));
  await screen.findByTestId('http-folder', undefined, { timeout: 10_000 });
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  resetDocuments();
  setStoredDocuments([documentOf(ID, shopText)]);
  useCollectionsStore.setState({ open: {}, problems: {} });
  useFolderStore.setState({ links: {}, session: undefined });
  http.listFolderLinks.mockResolvedValue([{ collectionId: ID, path: PATH }]);
  http.connectFolder.mockResolvedValue({ collectionId: ID, path: PATH });
  http.takeFolder.mockResolvedValue({ name: 'API', content: theirs });
  createDocument.mockImplementation(async (name: string, _type: string, content: string) =>
    documentOf('new', content, name)
  );
  updateDocument.mockImplementation(async (id: string, name: string | undefined, content: string) =>
    documentOf(id, content, name)
  );
});
afterEach(cleanup);

describe('writing to the folder', () => {
  it('shows the files, and writes when told to', async () => {
    await open(planOf({ leftAlone: ['notes.txt'], leftAloneCount: 1, pendingCount: 2 }), 'write');
    expect(http.planFolder).toHaveBeenCalledWith({
      direction: 'write',
      source: { collectionId: ID },
      choices: {},
      collection: { name: 'API', content: shopText }
    });
    expect(screen.getByTestId('http-folder-changes').textContent).toContain('One.yaml');
    expect(screen.getByTestId('http-folder').textContent).toContain('notes.txt');
    expect(screen.getByTestId('http-folder-pending').textContent).toContain('2 changes');
    expect(http.writeFolder).not.toHaveBeenCalled();
    await press('Write to the Folder');
    expect(http.writeFolder).toHaveBeenCalledWith('p1', []);
    expect(useFolderStore.getState().session).toBeUndefined();
  });

  it('offers nothing to do when nothing differs', async () => {
    await open(planOf({ changes: [], changeCount: 0 }), 'write');
    expect(screen.queryByRole('button', { name: 'Write to the Folder' })).toBeNull();
    expect(screen.getByTestId('http-folder').textContent).toContain('nothing to write');
  });

  it('waits until each credential is confirmed, and asks again after a new look', async () => {
    const secrets = [
      { key: 'item:r1', label: 'One', itemId: 'r1' },
      { key: 'collection', label: 'The sign-in of the collection' }
    ];
    await open(planOf({ secrets }), 'write');
    const confirmAll = () => {
      for (const { label } of secrets) {
        fireEvent.click(screen.getByLabelText(`Write the credential in ${label} anyway`));
      }
    };
    expect(button('Write to the Folder').disabled).toBe(true);
    confirmAll();
    expect(button('Write to the Folder').disabled).toBe(false);
    await press('Look Again');
    expect(button('Write to the Folder').disabled).toBe(true);
    confirmAll();
    await press('Write to the Folder');
    expect(http.writeFolder).toHaveBeenCalledWith('p1', ['item:r1', 'collection']);
  });

  it('goes to where a credential is', async () => {
    await open(planOf({ secrets: [{ key: 'item:r1', label: 'One', itemId: 'r1' }] }), 'write');
    await press('Show');
    expect(listTabs('http-request').map(({ payload }) => payload)).toEqual([
      { collectionId: ID, requestId: 'r1' }
    ]);
    expect(useFolderStore.getState().session).toBeUndefined();
  });

  it('keeps the dialog, with the reason, when it failed', async () => {
    await open(planOf(), 'write');
    http.writeFolder.mockRejectedValueOnce(new Error('One.yaml was not written.'));
    await press('Write to the Folder');
    expect(screen.getByRole('alert').textContent).toContain('One.yaml was not written.');
  });
});

describe('reading from the folder', () => {
  it('names the files that cannot be read, and offers nothing', async () => {
    const problems = ['One.yaml has a merge conflict marker in line 3'];
    await open({ kind: 'problems', problems, problemCount: 4 }, 'read');
    expect(screen.getByRole('alert').textContent).toContain(problems[0]);
    expect(screen.getByRole('alert').textContent).toContain('and 3 more');
    expect(button('Read from the Folder').disabled).toBe(true);
  });

  it('takes it into an open collection and saves it', async () => {
    show();
    await open(planOf(), 'read');
    await press('Read from the Folder');
    const collection = getOpenCollection(ID)?.collection;
    expect(collection && findRequest(collection, 'r1')?.request.url).toBe('https://theirs');
    expect(updateDocument.mock.lastCall?.slice(0, 3)).toEqual([ID, undefined, theirs]);
    expect(http.folderTaken).toHaveBeenCalledWith('p1', ID);
  });

  it('takes it into a closed one, with a new name', async () => {
    http.takeFolder.mockResolvedValue({ name: 'Renamed', content: theirs });
    await open(planOf(), 'read');
    await press('Read from the Folder');
    expect(updateDocument.mock.calls[0].at(-1)).toBe(shopText);
    expect(getCloudSyncState().documents[0]).toMatchObject({ name: 'Renamed', content: theirs });
  });

  it('never overwrites an edit made after the changes were shown', async () => {
    show();
    await open(planOf(), 'read');
    act(() => editCollection(ID, was => addRequest(was, { id: 'r2', name: 'Two' })));
    await press('Read from the Folder');
    expect(screen.getByRole('alert').textContent).toContain('changed meanwhile');
    expect(updateDocument).not.toHaveBeenCalled();
    expect(http.folderTaken).not.toHaveBeenCalled();
  });

  it('keeps a name that was given after the changes were shown', async () => {
    http.takeFolder.mockResolvedValue({ name: 'Other', content: theirs });
    show();
    await open(planOf(), 'read');
    act(() =>
      useCollectionsStore.setState(({ open: shown }) => ({
        open: { ...shown, [ID]: { ...shown[ID], name: 'Mine' } }
      }))
    );
    await press('Read from the Folder');
    expect(screen.getByRole('alert').textContent).toContain('changed meanwhile');
    expect(updateDocument).not.toHaveBeenCalled();
  });

  it('asks which side to keep for each conflict', async () => {
    const conflict = { key: 'r1', label: 'One', kind: 'changed', places: ['request.url'] } as const;
    const other = { key: 'r2', label: 'Two', kind: 'deleted-in-folder', places: [] } as const;
    const conflicts = [
      { ...conflict, places: ['request.url'] },
      { ...other, places: [] }
    ];
    await open(planOf({ changes: [], changeCount: 0, conflicts }), 'read');
    expect(button('Read from the Folder').disabled).toBe(true);
    const list = within(screen.getByTestId('http-folder-conflicts'));
    expect(list.getByText('changed on both sides: request.url')).toBeTruthy();
    http.planFolder.mockResolvedValue(
      planOf({
        changes: [],
        changeCount: 0,
        conflicts: conflicts.map(each => ({ ...each, choice: 'folder' as const }))
      })
    );
    expect(screen.getByTestId('http-folder').textContent).not.toContain('With this choice');
    await press('All as in the folder');
    expect(http.planFolder.mock.lastCall?.[0].choices).toEqual({ r1: 'folder', r2: 'folder' });
    expect(button('Read from the Folder').disabled).toBe(false);
    expect(screen.getByTestId('http-folder').textContent).toContain('With this choice');
  });
});

describe('the link', () => {
  const labels = () => collectionFolderItems(ID).map(({ label }) => label);

  it('changes what the menus offer', async () => {
    http.pickFolder.mockResolvedValue(pick());
    http.planFolder.mockResolvedValue(planOf());
    expect(labels()).toEqual(['Connect to a Folder…', 'Open a Collection from a Folder…']);
    await connectToFolder(ID);
    expect(confirm).not.toHaveBeenCalled();
    expect(useFolderStore.getState().session?.direction).toBe('write');
    expect(folderFileActions(ID)).toHaveLength(2);
    await disconnectFolder(ID);
    expect(labels()).toHaveLength(2);
  });

  it('is asked about when the folder holds something else', async () => {
    confirm.mockResolvedValueOnce(false);
    http.pickFolder.mockResolvedValue(pick({ holds: 'other-files', examples: ['main.go'] }));
    await connectToFolder(ID);
    expect(confirm.mock.lastCall?.[0].message).toContain('main.go');
    expect(http.connectFolder).not.toHaveBeenCalled();
    http.pickFolder.mockResolvedValue(pick({ holds: 'collection' }));
    http.planFolder.mockResolvedValue(planOf());
    await connectToFolder(ID);
    expect(useFolderStore.getState().session?.direction).toBe('read');
  });

  it('comes with a collection that is opened from a folder, once', async () => {
    http.pickFolder.mockResolvedValue(pick({ holds: 'collection' }));
    http.planFolder.mockResolvedValue(planOf());
    renderHost();
    await act(() => openFromFolder());
    await screen.findByTestId('http-folder');
    http.folderTaken.mockRejectedValueOnce(new Error('disk full'));
    await press('Open');
    expect(createDocument).toHaveBeenCalledTimes(1);
    expect(alert.mock.lastCall?.[0].message).toBe('disk full');
    expect(useFolderStore.getState().session).toBeUndefined();
  });
});
