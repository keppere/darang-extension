// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // The host's stores read the bridge when they load; nothing here calls it.
  const handler: ProxyHandler<() => void> = {
    get: (_target, name) => (name === 'then' ? undefined : new Proxy(() => undefined, handler)),
    apply: () => Promise.resolve(null)
  };
  Object.assign(window, { electron: new Proxy(() => undefined, handler) });
});

const { api, events, dialogs, documents, tabs, sendRequest, openTab } = vi.hoisted(() => ({
  api: { listHistory: vi.fn(), readHistory: vi.fn(), clearHistory: vi.fn(async () => {}) },
  events: new Set<() => void>(),
  dialogs: { alert: vi.fn(), confirm: vi.fn() },
  documents: [] as { id: string; type: string; name: string; content: string }[],
  tabs: [] as object[],
  sendRequest: vi.fn(async () => {}),
  openTab: vi.fn()
}));
vi.mock('../http.api', () => ({ httpApi: api }));
vi.mock('../request/sendRequest', () => ({ sendRequest }));
vi.mock('@host/renderer/uiState', () => ({ hostDialogs: dialogs }));
vi.mock('@host/renderer/tabs', () => ({ openTab, listTabs: () => [] }));
vi.mock('@host/renderer/cloudDocuments', () => ({
  getHostCloudDocuments: () => documents,
  getCloudSyncState: () => ({ documents, hasLoaded: true }),
  getScopedCloudDocuments: () => documents,
  createCloudDocumentRecord: async (input: { name: string; type: string; content: string }) => ({
    id: 'single',
    ...input
  }),
  updateCloudDocumentRecord: async (input: { id: string; content: string }) => ({
    ...documents.find(({ id }) => id === input.id),
    ...input
  }),
  upsertCloudDocument: (document: { id: string } & (typeof documents)[number]) => {
    const at = documents.findIndex(({ id }) => id === document.id);
    documents.splice(at < 0 ? documents.length : at, at < 0 ? 0 : 1, document);
  },
  getHostTabs: () => tabs,
  isHostSyncOrAuthBusy: () => false,
  isCloudDocumentDeletedHere: () => true
}));
vi.mock('@host/renderer/ipc', () => ({
  onExtensionEvent: (_event: string, listener: () => void) => {
    events.add(listener);
    return () => events.delete(listener);
  },
  extensionIpcAvailable: () => false
}));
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
import type { HttpHistoryEntry } from '@ext/http/shared/history.types';
import { emptyCollection, serializeCollection } from '@ext/http/shared/collectionDocument';
import { addRequest, editRequest, findRequest } from '@ext/http/shared/collectionEdits';
import {
  getOpenCollection,
  showCollection,
  useCollectionsStore,
  type OpenCollection
} from '../collections/collections.store';
import { reconcileCollections } from '../collections/collectionSync';
import { chooseEnvironment, getCollectionView } from '../collections/collectionViews.store';
import { useEnvironmentsStore } from '../environments.store';
import { HistoryTab } from './HistoryTab';

const template = { method: 'GET', url: '{{baseUrl}}/users', params: [], headers: [] };
const entry = (fields: Partial<HttpHistoryEntry> = {}): HttpHistoryEntry => ({
  id: 'h1',
  sentAt: Date.now(),
  collectionId: 'c1',
  requestId: 'r1',
  name: 'List users',
  method: 'GET',
  url: 'https://api.test/users',
  status: 200,
  durationMs: 12,
  size: 5,
  template,
  isBodyLeftOut: false,
  ...fields
});

/** The saved request as `openTab` gets it. */
const ownTab = ['http-request', { collectionId: 'c1', requestId: 'r1' }, expect.anything()];
/** What the tab of a request in the collection brings into the window. */
const loaded = {
  collection: addRequest(emptyCollection(), { id: 'r1', name: 'List users' })
} as OpenCollection;
const setEnvironments = (...environments: object[]) =>
  useEnvironmentsStore.setState({
    environments: environments.map(environment => ({ baseUrl: '', ...environment })) as never
  });
const message = () => (dialogs.alert.mock.calls[0]?.[0] as { message: string }).message;

async function show(shown: HttpHistoryEntry): Promise<void> {
  api.listHistory.mockResolvedValue([shown]);
  api.readHistory.mockResolvedValue(shown);
  render(
    <StrictMode>
      <HistoryTab payload={{}} isActive />
    </StrictMode>
  );
  await screen.findAllByTestId('http-history-row');
}
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
/** The request that was opened in no collection. */
const openedCopy = () => {
  const [, ref] = openTab.mock.calls[0] as [string, { collectionId: string; requestId: string }];
  const { items } = getOpenCollection(ref.collectionId)!.collection;
  return { ref, item: findRequest({ ...emptyCollection(), items }, ref.requestId)! };
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useCollectionsStore.setState({ open: {}, problems: {} });
  useEnvironmentsStore.setState({ environments: [] });
  chooseEnvironment('c1', undefined);
  chooseEnvironment('single', undefined);
  openTab.mockImplementation((kind: string, payload: { collectionId: string }) => {
    tabs.splice(0, 1, { extension: { kind, payload } });
    if (payload.collectionId === 'single') reconcileCollections();
  });
  tabs.length = 0;
  const collection = editRequest(
    addRequest(emptyCollection(), { id: 'r1', name: 'List users' }),
    'r1',
    request => ({ ...request, ...template })
  );
  const variables = [{ id: 'v', name: 'page', value: '1' }];
  const content = serializeCollection({ ...collection, variables });
  documents.splice(0, documents.length, {
    id: 'c1',
    type: 'http-collection',
    name: 'API',
    content
  });
});
afterEach(cleanup);

it('lists earlier requests, follows new ones and searches', async () => {
  await show(entry({ environmentId: 'e1' }));
  act(() =>
    useEnvironmentsStore.setState({ environments: [{ id: 'e1', name: 'Staging' }] as never })
  );
  await waitFor(() =>
    expect(screen.getByTestId('http-history-row').textContent).toContain('Staging')
  );
  api.listHistory.mockResolvedValue([entry(), entry({ id: 'h2', status: undefined })]);
  act(() => events.forEach(listener => listener()));
  await waitFor(() => expect(screen.getAllByTestId('http-history-row')).toHaveLength(2));
  expect(screen.getByText('No reply')).toBeDefined();
  api.listHistory.mockResolvedValue([]);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'zzz' } });
  await screen.findByText('Nothing matches.');
  expect(api.listHistory).toHaveBeenLastCalledWith({ collectionId: undefined, search: 'zzz' });
});

it('goes to the request itself while it is unchanged, and sends that one again', async () => {
  await show(entry());
  press('Open List users');
  await waitFor(() => expect(openTab.mock.calls).toEqual([ownTab]));
  expect(sendRequest).not.toHaveBeenCalled();

  press('Send List users again');
  await waitFor(() => expect(openTab.mock.calls).toEqual([ownTab, ownTab]));
  // Its tab loads the collection first.
  expect(sendRequest).not.toHaveBeenCalled();
  act(() => showCollection('c1', loaded));
  await waitFor(() =>
    expect(sendRequest).toHaveBeenCalledWith({ collectionId: 'c1', requestId: 'r1' })
  );
});

it('opens a copy in no collection when the request changed since', async () => {
  await show(entry({ template: { ...template, method: 'DELETE' } }));
  press('Send List users again');
  await waitFor(() => expect(sendRequest).toHaveBeenCalledOnce());
  const { ref, item } = openedCopy();
  expect(sendRequest).toHaveBeenCalledWith(ref);
  expect(ref.collectionId).toBe('single');
  expect(item.environment?.values).toEqual([{ id: 'v', name: 'page', value: '1' }]);
  expect(item).toMatchObject({ name: 'List users', request: { method: 'DELETE' } });
  expect(openTab.mock.calls).not.toContainEqual(ownTab);
});

it('sends nothing with a gap where a password was', async () => {
  const headers = [{ id: 'h', name: 'X-Api-Key', value: '••••' }];
  await show(entry({ collectionId: undefined, template: { ...template, headers } }));
  press('Send List users again');
  await waitFor(() => expect(dialogs.alert).toHaveBeenCalledOnce());
  expect(dialogs.alert.mock.calls[0][0].message).toContain('••••');
  expect(openedCopy().item).toMatchObject({ request: { headers } });
  expect(sendRequest).not.toHaveBeenCalled();
});

it('sends an unchanged request only in the environment of its row', async () => {
  setEnvironments({ id: 'e1', name: 'Staging' }, { id: 'e2', name: 'Live' });
  chooseEnvironment('c1', 'e2');
  await show(entry({ environmentId: 'e1' }));
  press('Send List users again');
  await waitFor(() => expect(openTab).toHaveBeenCalledOnce());
  act(() => showCollection('c1', loaded));
  await waitFor(() => expect(dialogs.alert).toHaveBeenCalledOnce());
  expect(message()).toMatch(/“Staging”.*“Live”/);
  expect(sendRequest).not.toHaveBeenCalled();
  expect(getCollectionView('c1').environmentId).toBe('e2');

  act(() => chooseEnvironment('c1', 'e1'));
  press('Send List users again');
  await waitFor(() => expect(sendRequest).toHaveBeenCalledOnce());
});

it('opens a changed request in the environment of its row and sends it there, whatever is chosen around it', async () => {
  setEnvironments({ id: 'e1', name: 'Staging' }, { id: 'e2', name: 'Live' });
  chooseEnvironment('c1', 'e2');
  await show(entry({ environmentId: 'e1', template: { ...template, method: 'DELETE' } }));
  press('Send List users again');
  await waitFor(() => expect(sendRequest).toHaveBeenCalledOnce());
  expect(openedCopy().item.environment?.environmentId).toBe('e1');
  expect(dialogs.alert).not.toHaveBeenCalled();
});

it.each([
  ['gone', [{ id: 'e2', name: 'Live' }]],
  ['cannot be used', [{ id: 'e1', name: 'Staging', problem: 'locked' }]]
])('does not send in an environment that is %s', async (words, environments) => {
  setEnvironments(...environments);
  chooseEnvironment('c1', 'e1');
  await show(entry({ environmentId: 'e1', collectionId: undefined }));
  press('Send List users again');
  await waitFor(() => expect(dialogs.alert).toHaveBeenCalledOnce());
  expect(message()).toContain(words);
  // Not left out: the one chosen around the copy would then take its place.
  expect(openedCopy().item.environment?.environmentId).toBe('e1');
  expect(sendRequest).not.toHaveBeenCalled();
});

it('sends an unchanged request not at once when the history does not have all of it', async () => {
  const body = { kind: 'text', text: 'password=x' } as const;
  const collection = editRequest(
    addRequest(emptyCollection(), { id: 'r1', name: 'List users' }),
    'r1',
    request => ({ ...request, ...template, body })
  );
  documents[0].content = serializeCollection(collection);
  await show(entry({ isBodyLeftOut: true }));
  press('Send List users again');
  await waitFor(() => expect(openTab).toHaveBeenCalledOnce());
  act(() => showCollection('c1', loaded));
  await waitFor(() => expect(dialogs.alert).toHaveBeenCalledOnce());
  expect(message()).toContain('may have changed');
  expect(sendRequest).not.toHaveBeenCalled();
});

it('does not send when its collection cannot be shown, or its tab was closed', async () => {
  await show(entry());
  press('Send List users again');
  await waitFor(() => expect(openTab).toHaveBeenCalledOnce());
  act(() => useCollectionsStore.setState({ problems: { c1: 'The saved copy is damaged.' } }));
  await waitFor(() => expect(dialogs.alert).toHaveBeenCalledOnce());
  expect(message()).toBe('The saved copy is damaged.');

  dialogs.alert.mockClear();
  useCollectionsStore.setState({ problems: {} });
  press('Send List users again');
  await waitFor(() => expect(openTab.mock.calls).toEqual([ownTab, ownTab]));
  tabs.length = 0;
  act(() => reconcileCollections());
  await waitFor(() => expect(dialogs.alert).toHaveBeenCalledOnce());
  expect(sendRequest).not.toHaveBeenCalled();
});

it('shows nothing of another account while it loads', async () => {
  await show(entry());
  api.listHistory.mockReturnValue(new Promise(() => undefined));
  act(() => setEnvironments());
  expect(screen.queryAllByTestId('http-history-row')).toHaveLength(0);
});

it('offers to clear only what is listed whole', async () => {
  await show(entry());
  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Clear history' });
  expect(button.disabled).toBe(false);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'users' } });
  expect(button.disabled).toBe(true);
});

it('is cleared after a yes', async () => {
  await show(entry());
  dialogs.confirm.mockResolvedValueOnce(false);
  press('Clear history');
  await waitFor(() => expect(dialogs.confirm).toHaveBeenCalledOnce());
  expect(api.clearHistory).not.toHaveBeenCalled();
  dialogs.confirm.mockResolvedValueOnce(true);
  press('Clear history');
  await waitFor(() => expect(api.clearHistory).toHaveBeenCalledWith(undefined));
});

it('does not send in the environment of the single requests what was sent without one', async () => {
  setEnvironments({ id: 'e2', name: 'Live' });
  chooseEnvironment('single', 'e2');
  await show(entry({ collectionId: undefined }));
  press('Send List users again');
  await waitFor(() => expect(dialogs.alert).toHaveBeenCalledOnce());
  expect(message()).toContain('“Live”');
  expect(sendRequest).not.toHaveBeenCalled();
});

it('does not copy a variable that holds a credential', async () => {
  const variables = [{ id: 'v', name: 'apiToken', value: 'typed-token' }];
  documents[0].content = serializeCollection({ ...emptyCollection(), variables });
  await show(entry());
  press('Open List users');
  await waitFor(() => expect(dialogs.alert).toHaveBeenCalledOnce());
  expect(message()).toContain('“apiToken”');
  expect(documents.find(({ id }) => id === 'single')?.content).not.toContain('typed-token');
});

it('opens a copy with the values it was sent with, when those of the request are others now', async () => {
  const values = [{ id: 'v1', name: 'page', value: '7' }];
  await show(entry({ values }));
  press('Open List users');
  await waitFor(() => expect(openTab).toHaveBeenCalled());
  expect(openedCopy().item).toMatchObject({ environment: { values } });
});
