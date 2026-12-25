// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as HostUi from '@host/renderer/ui';

vi.hoisted(() => {
  // The host's stores read the bridge when they load; nothing here calls it.
  const handler: ProxyHandler<() => void> = {
    get: (_target, name) => (name === 'then' ? undefined : new Proxy(() => undefined, handler)),
    apply: () => Promise.resolve(null)
  };
  Object.assign(window, { electron: new Proxy(() => undefined, handler) });
});

const { api, events } = vi.hoisted(() => ({
  api: {
    startMock: vi.fn(async () => {}),
    updateMock: vi.fn(async () => {}),
    stopMock: vi.fn(async () => {}),
    mockStatus: vi.fn()
  },
  events: new Map<string, (payload: { collectionId: string }) => void>()
}));
vi.mock('../http.api', () => ({ httpApi: api }));
vi.mock('@host/renderer/ipc', async importOriginal => ({
  ...(await importOriginal<object>()),
  onExtensionEvent: (name: string, listener: () => void) => {
    events.set(name, listener);
    return () => events.delete(name);
  }
}));
// happy-dom has no layout, so the virtual list would draw no rows.
vi.mock('@host/renderer/ui', async importOriginal => ({
  ...(await importOriginal<typeof HostUi>()),
  VirtualTree: ({ rows, renderRow, getRowId }: Parameters<typeof HostUi.VirtualTree>[0]) => (
    <div>
      {rows.map((row, index) => (
        <div key={getRowId(row)}>{renderRow(row, index)}</div>
      ))}
    </div>
  )
}));

import type { HttpExample } from '@ext/http/shared/collection.types';
import { emptyCollection } from '@ext/http/shared/collectionDocument';
import { addRequest, editRequest, editRequestItem } from '@ext/http/shared/collectionEdits';
import type { MockStatus } from '@ext/http/shared/mock/mock.types';
import {
  editCollection,
  forgetCollection,
  showCollection,
  useCollectionsStore
} from '../collections/collections.store';
import { changeMockView, dropCollectionView } from '../collections/collectionViews.store';
import { useEnvironmentsStore } from '../environments.store';
import { useMocksStore } from './mocks.store';
import { MockSync } from './MockSync';
import { MockTab } from './MockTab';

const example = (id: string, status: number, more: Partial<HttpExample> = {}): HttpExample => ({
  id,
  name: id,
  status,
  statusText: '',
  headers: [],
  ...more
});
const setExamples = (requestId: string, examples: HttpExample[]) =>
  editCollection('c1', collection =>
    editRequestItem(collection, requestId, item => ({ ...item, examples }))
  );

/** What main says from now on, and that it does. */
async function say(status: MockStatus): Promise<void> {
  api.mockStatus.mockResolvedValue(status);
  await act(async () => events.get('http:mock-changed')?.({ collectionId: 'c1' }));
}
const RUNNING: MockStatus = { state: { kind: 'running', port: 4100 }, log: [] };

beforeEach(() => {
  let collection = emptyCollection();
  for (const id of ['users', 'orders']) {
    collection = addRequest(collection, { id, name: id });
    collection = editRequest(collection, id, request => ({
      ...request,
      url: `{{baseUrl}}/${id}/{{id}}`
    }));
  }
  showCollection('c1', { name: 'Shop', collection } as never);
  api.mockStatus.mockResolvedValue({ state: { kind: 'off' }, log: [] });
});
afterEach(() => {
  cleanup();
  dropCollectionView('c1');
  useCollectionsStore.setState({ open: {}, problems: {} });
  useMocksStore.setState({ statuses: {}, updateProblems: {} });
  vi.clearAllMocks();
});

const show = async () => {
  render(
    <StrictMode>
      <MockSync />
      <MockTab payload={{ collectionId: 'c1' }} isActive />
    </StrictMode>
  );
  await waitFor(() => expect(api.mockStatus).toHaveBeenCalled());
};

it('says how to save an example where there is none, and starts nothing by itself', async () => {
  await show();
  expect(screen.getByTestId('http-mock-empty').textContent).toContain('Save as example');
  act(() => setExamples('users', [example('Found', 200)]));
  expect(screen.queryByTestId('http-mock-empty')).toBeNull();
  expect(api.startMock).not.toHaveBeenCalled();
});

it('lists what is served and what is not, and starts with what was typed and chosen', async () => {
  setExamples('users', [example('Found', 200), example('Gone', 404, { isCut: true })]);
  changeMockView('c1', { exampleIds: { users: 'Gone' } });
  await show();
  const rows = screen.getAllByTestId('http-mock-route').map(row => row.textContent);
  expect(rows[0]).toContain('/users/{{id}}');
  expect(rows[0]).toContain('Body is cut');
  expect(rows[1]).toContain('Not served: no example');
  expect(screen.getByLabelText('Example for users').textContent).toContain('Gone');

  fireEvent.change(screen.getByLabelText('Port'), { target: { value: '80' } });
  expect(screen.getByTestId<HTMLButtonElement>('http-mock-start').disabled).toBe(true);
  expect(screen.getByText(/Enter a port from 1024/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Port'), { target: { value: '4100' } });
  fireEvent.change(screen.getByLabelText('Delay (ms)'), { target: { value: '20' } });
  fireEvent.click(screen.getByTestId('http-mock-start'));
  await waitFor(() => expect(api.startMock).toHaveBeenCalledOnce());
  expect(api.startMock).toHaveBeenCalledWith({
    collectionId: 'c1',
    port: 4100,
    delayMs: 20,
    allowsWebPages: false,
    routes: [expect.objectContaining({ requestId: 'users', exampleId: 'Gone' })]
  });
});

it('keeps the port on this device, and never that web pages may use it', () => {
  changeMockView('c1', { port: '4100', allowsWebPages: true });
  const stored = localStorage.getItem('darang:http:collection:c1') ?? '';
  expect(JSON.parse(stored).mock.port).toBe('4100');
  expect(JSON.stringify(useCollectionsStore.getState().open.c1.collection)).not.toContain('4100');
});

it('shows why it did not start, and that it ended', async () => {
  setExamples('users', [example('Found', 200)]);
  api.startMock.mockRejectedValueOnce(new Error('Port 4100 is in use by another program.'));
  await show();
  fireEvent.click(screen.getByTestId('http-mock-start'));
  expect((await screen.findByRole('alert')).textContent).toContain('in use');
  await say({ state: { kind: 'ended', message: 'The process ended.' }, log: [] });
  expect(screen.getByTestId('http-mock-start')).toBeTruthy();
});

it('shows no error for a start that the user takes back', async () => {
  setExamples('users', [example('Found', 200)]);
  let refuse: (err: Error) => void = () => {};
  api.startMock.mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
  await show();
  fireEvent.click(screen.getByTestId('http-mock-start'));
  await say({ state: { kind: 'starting' }, log: [] });
  fireEvent.click(screen.getByTestId('http-mock-stop'));
  await act(async () => refuse(new Error('The mock server was stopped before it began.')));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('shows the address and the log, stops, and saves an environment', async () => {
  setExamples('users', [example('Found', 200)]);
  const save = vi.fn(async () => 'e1');
  useEnvironmentsStore.setState({ environments: [{ name: 'Shop (mock)' }] as never, save });
  await show();
  await say({
    ...RUNNING,
    log: [
      {
        id: 1,
        at: 0,
        method: 'GET',
        path: '/users/1',
        status: 200,
        result: { kind: 'example', name: 'Found' }
      },
      { id: 2, at: 0, method: 'GET', path: '/x', status: 404, result: { kind: 'no-match' } }
    ]
  });
  expect(screen.getByTestId('http-mock-address').textContent).toBe('http://127.0.0.1:4100');
  expect(screen.getByLabelText<HTMLInputElement>('Port').disabled).toBe(true);
  const entries = screen.getAllByTestId('http-mock-log-entry').map(entry => entry.textContent);
  expect(entries[0]).toContain('no match');
  expect(entries[1]).toContain('Found');

  fireEvent.click(screen.getByRole('button', { name: 'Make an environment' }));
  await screen.findByText(/Saved the environment "Shop \(mock\) 2"/);
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ baseUrl: 'http://127.0.0.1:4100', environment: 'development' })
  );
  fireEvent.click(screen.getByTestId('http-mock-stop'));
  expect(api.stopMock).toHaveBeenCalledWith('c1');
});

it('gives a running server the changes of the collection, and ends it with the collection', async () => {
  setExamples('users', [example('Found', 200)]);
  await show();
  await say(RUNNING);
  await waitFor(() => expect(api.updateMock).toHaveBeenCalled());
  api.updateMock.mockClear();
  act(() => {
    setExamples('orders', [example('One', 200)]);
    setExamples('orders', [example('Two', 200)]);
  });
  await waitFor(() => expect(api.updateMock).toHaveBeenCalled());
  expect(api.updateMock).toHaveBeenCalledOnce();
  expect(api.updateMock).toHaveBeenCalledWith(
    'c1',
    expect.objectContaining({
      routes: [expect.anything(), expect.objectContaining({ requestId: 'orders' })]
    })
  );
  expect(api.stopMock).not.toHaveBeenCalled();
  act(() => forgetCollection('c1'));
  await waitFor(() => expect(api.stopMock).toHaveBeenCalledWith('c1'));
});
