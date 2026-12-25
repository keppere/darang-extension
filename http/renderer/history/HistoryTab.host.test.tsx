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

const { api, events, dialogs, documents, sendRequest, openTab, openDocument } = vi.hoisted(() => ({
  api: { listHistory: vi.fn(), readHistory: vi.fn(), clearHistory: vi.fn(async () => {}) },
  events: new Set<() => void>(),
  dialogs: { alert: vi.fn(), confirm: vi.fn() },
  documents: [] as { id: string; type: string; name: string; content: string }[],
  sendRequest: vi.fn(async () => {}),
  openTab: vi.fn(),
  openDocument: vi.fn()
}));
vi.mock('../http.api', () => ({ httpApi: api }));
vi.mock('../request/sendRequest', () => ({ sendRequest }));
vi.mock('@host/renderer/uiState', () => ({ hostDialogs: dialogs }));
vi.mock('@host/renderer/tabs', () => ({ openTab, listTabs: () => [] }));
vi.mock('@host/renderer/cloudDocuments', () => ({
  getHostCloudDocuments: () => documents,
  getCloudSyncState: () => ({ documents }),
  openHostCloudDocumentTab: openDocument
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
import { addRequest, editRequest } from '@ext/http/shared/collectionEdits';
import {
  getOpenCollection,
  showCollection,
  useCollectionsStore
} from '../collections/collections.store';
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
  const { variables, items } = getOpenCollection(ref.collectionId)!.collection;
  return { ref, variables, item: items[0] };
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useCollectionsStore.setState({ open: {}, problems: {} });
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
  await waitFor(() => expect(openDocument).toHaveBeenCalledOnce());
  expect(openTab).not.toHaveBeenCalled();
  expect(sendRequest).not.toHaveBeenCalled();

  press('Send List users again');
  await waitFor(() => expect(openDocument).toHaveBeenCalledTimes(2));
  // Its tab loads the collection first.
  expect(sendRequest).not.toHaveBeenCalled();
  act(() => showCollection('c1', {} as never));
  await waitFor(() =>
    expect(sendRequest).toHaveBeenCalledWith({ collectionId: 'c1', requestId: 'r1' })
  );
});

it('opens a copy in no collection when the request changed since', async () => {
  await show(entry({ template: { ...template, method: 'DELETE' } }));
  press('Send List users again');
  await waitFor(() => expect(sendRequest).toHaveBeenCalledOnce());
  const { ref, variables, item } = openedCopy();
  expect(sendRequest).toHaveBeenCalledWith(ref);
  expect(ref.collectionId).toMatch(/^scratch:/);
  expect(variables).toEqual([{ id: 'v', name: 'page', value: '1' }]);
  expect(item).toMatchObject({ name: 'List users', request: { method: 'DELETE' } });
  expect(openDocument).not.toHaveBeenCalled();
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
