// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';

const { api, confirm, openMockTab } = vi.hoisted(() => ({
  api: { startMock: vi.fn(), stopMock: vi.fn(), mockStatus: vi.fn() },
  confirm: vi.fn(),
  openMockTab: vi.fn()
}));
vi.mock('../http.api', () => ({ httpApi: api }));
vi.mock('@host/renderer/uiState', () => ({ hostDialogs: { confirm } }));
vi.mock('@host/renderer/cloudDocuments', () => ({
  getScopedCloudDocuments: () => [{ id: 'c1', type: 'http-collection', name: 'Shop' }]
}));
vi.mock('../mock/mockTabs', () => ({ openMockTab }));
vi.mock('../collections/collectionSync', () => ({ whenLoaded: async () => undefined }));

import { emptyCollection } from '@ext/http/shared/collectionDocument';
import { addRequest, editRequest, editRequestItem } from '@ext/http/shared/collectionEdits';
import { showCollection } from '../collections/collections.store';
import { changeMockView, getCollectionView } from '../collections/collectionViews.store';
import { runHttpMockServer } from './mockAction';

const use = (state: 'start' | 'stop', collectionId = 'c1') =>
  runHttpMockServer({ type: 'http_mock_server', collectionId, state });

function show(hasExample: boolean): void {
  let collection = addRequest(emptyCollection(), { id: 'r1', name: 'Users' });
  collection = editRequest(collection, 'r1', request => ({ ...request, url: '{{baseUrl}}/users' }));
  collection = editRequestItem(collection, 'r1', item => ({
    ...item,
    examples: hasExample ? [{ id: 'x', name: 'x', status: 200, statusText: '', headers: [] }] : []
  }));
  showCollection('c1', { name: 'Shop', collection } as never);
}

beforeEach(() => {
  vi.resetAllMocks();
  let state: object = { kind: 'off' };
  api.mockStatus.mockImplementation(async () => ({ state, log: [] }));
  api.startMock.mockImplementation(async () => void (state = { kind: 'running', port: 4100 }));
  api.stopMock.mockImplementation(async () => void (state = { kind: 'off' }));
  show(true);
});

it('starts after a yes, with web pages off also where they were on, and gives the address', async () => {
  changeMockView('c1', { allowsWebPages: true });
  confirm.mockResolvedValue(true);
  expect(await use('start')).toMatchObject({ address: 'http://127.0.0.1:4100' });
  expect(confirm).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ message: expect.stringContaining('on this computer only') })
  );
  expect(api.startMock).toHaveBeenCalledWith(expect.objectContaining({ allowsWebPages: false }));
  // What the running server is given later comes from here.
  expect(getCollectionView('c1').mock?.allowsWebPages).toBe(false);
  expect(openMockTab).toHaveBeenCalledWith('c1');

  expect(await use('start')).toMatchObject({ address: 'http://127.0.0.1:4100' });
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(await use('stop')).toMatchObject({ state: 'stopped' });
  expect(api.stopMock).toHaveBeenCalledWith('c1');
});

it('changes nothing after a no', async () => {
  changeMockView('c1', { allowsWebPages: true });
  confirm.mockResolvedValue(false);
  expect(await use('start')).toBe('cancelled');
  expect(api.startMock).not.toHaveBeenCalled();
  expect(getCollectionView('c1').mock?.allowsWebPages).toBe(true);
});

it('says why it did not start', async () => {
  confirm.mockResolvedValue(true);
  api.startMock.mockRejectedValue(new Error('Port 4100 is in use.'));
  await expect(use('start')).rejects.toThrow('Port 4100 is in use.');
  show(false);
  await expect(use('start')).rejects.toThrow('example reply');
  expect(confirm).toHaveBeenCalledTimes(1);
  await expect(use('start', 'no')).rejects.toThrow('not found');
});
