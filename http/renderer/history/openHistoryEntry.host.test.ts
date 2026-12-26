// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';

const { httpApi, alert, sendRequest, stored } = vi.hoisted(() => ({
  httpApi: { readHistory: vi.fn(), listEnvironments: vi.fn() },
  alert: vi.fn(),
  sendRequest: vi.fn(),
  stored: new Map<string, unknown>()
}));
vi.mock('../http.api', () => ({ httpApi }));
vi.mock('@host/renderer/uiState', () => ({ hostDialogs: { alert } }));
vi.mock('@host/renderer/ipc', () => ({
  onExtensionEvent: () => () => undefined,
  extensionIpcAvailable: () => true
}));
vi.mock('../request/sendRequest', () => ({ sendRequest }));
vi.mock('../collections/collectionSync', () => ({ whenLoaded: () => Promise.resolve() }));
vi.mock('../collections/collectionTabs', () => ({ openRequestTab: vi.fn() }));
vi.mock('../collections/storedCollections', () => ({
  readCollection: (id: string) => stored.get(id)
}));
vi.mock('../single/newRequest', () => ({
  openNewRequest: (content: NewRequest) => {
    const collection = placeRequest(emptyDefaultCollection(), newRequestItem('copy', content));
    const text = serializeCollection(collection);
    showCollection('default', {
      name: 'API Client',
      collection,
      saved: collection,
      baseText: text,
      stored: { updatedAt: '1', content: text },
      replaced: []
    });
    return Promise.resolve({ collectionId: 'default', requestId: 'copy' });
  }
}));

import { emptyCollection, serializeCollection } from '@ext/http/shared/collectionDocument';
import { findRequest } from '@ext/http/shared/collectionEdits';
import {
  emptyDefaultCollection,
  newRequestItem,
  placeRequest,
  type NewRequest
} from '@ext/http/shared/singleRequests';
import { getOpenCollection, showCollection } from '../collections/collections.store';
import { chooseEnvironment } from '../collections/collectionViews.store';
import { useEnvironmentsStore } from '../environments.store';
import { openHistoryEntry } from './openHistoryEntry';

const environments = ['Staging', 'Live'].map(id => ({ id, name: id, variables: [], secrets: [] }));
const entryIn = (environmentId?: string) => ({
  id: 'h',
  collectionId: 'c',
  requestId: 'r',
  name: 'Orders',
  environmentId,
  template: { method: 'GET', url: '/old', params: [], headers: [] },
  isBodyLeftOut: false
});
const copy = () => {
  const collection = getOpenCollection('default')?.collection;
  return collection && findRequest(collection, 'copy');
};

beforeEach(() => {
  vi.clearAllMocks();
  httpApi.listEnvironments.mockResolvedValue(environments);
  useEnvironmentsStore.setState({ environments: environments as never, hasLoaded: true });
  // The request it was sent as has changed since.
  const now = newRequestItem('r', { name: 'Orders', request: { url: '/new' } });
  stored.set('c', placeRequest(emptyCollection(), now));
  chooseEnvironment('c', 'Live');
  chooseEnvironment('default', 'Live');
});

it('sends a copy in the environment of its row, whatever its collection has chosen since', async () => {
  httpApi.readHistory.mockResolvedValue(entryIn('Staging'));
  await openHistoryEntry('h', { shouldSend: true });
  expect(alert).not.toHaveBeenCalled();
  expect(sendRequest).toHaveBeenCalledOnce();
  expect(copy()?.environment?.environmentId).toBe('Staging');
});

it.each([true, false])(
  'keeps an environment that is gone, and says so (to be sent: %s)',
  async shouldSend => {
    httpApi.readHistory.mockResolvedValue(entryIn('gone'));
    await openHistoryEntry('h', { shouldSend });
    expect(copy()?.environment?.environmentId).toBe('gone');
    expect(alert).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('is gone') as string })
    );
    expect(sendRequest).not.toHaveBeenCalled();
  }
);

it('says when a request without an environment now has the one of its place', async () => {
  httpApi.readHistory.mockResolvedValue(entryIn(undefined));
  await openHistoryEntry('h');
  expect(alert).toHaveBeenCalledWith(
    expect.objectContaining({ message: expect.stringContaining('“Live”') as string })
  );
});
