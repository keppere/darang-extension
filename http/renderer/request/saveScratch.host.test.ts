// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
  documents: [] as { id: string; name: string; content: string }[],
  openHostCloudDocumentTab: vi.fn()
}));
const tabs = vi.hoisted(() => ({ closeRequestTabs: vi.fn(), showInCollection: vi.fn() }));
vi.mock('@host/renderer/cloudDocuments', () => ({
  getCloudSyncState: () => ({ documents: host.documents }),
  openHostCloudDocumentTab: host.openHostCloudDocumentTab,
  createCloudDocumentRecord: vi.fn(),
  upsertCloudDocument: vi.fn()
}));
vi.mock('../collections/collectionTabs', () => ({ ...tabs, REQUEST_TAB: 'http-request' }));
vi.mock('@host/renderer/tabs', () => ({ openTab: vi.fn() }));
vi.mock('../http.api', () => ({ httpApi: {} }));

import type { HttpCollection } from '@ext/http/shared/collection.types';
import { emptyCollection, serializeCollection } from '@ext/http/shared/collectionDocument';
import { addRequest } from '@ext/http/shared/collectionEdits';
import { chooseEnvironment, getCollectionView } from '../collections/collectionViews.store';
import {
  forgetCollection,
  getOpenCollection,
  showCollection
} from '../collections/collections.store';
import { changeCredential, hasHeldCredentials } from './heldCredentials.store';
import { saveScratchTo } from './saveScratch';
import { isScratchWorthKeeping, openScratch } from './scratch';
import { openTab } from '@host/renderer/tabs';

const show = (id: string, collection: HttpCollection) =>
  showCollection(id, {
    name: 'C',
    collection,
    saved: collection,
    baseText: serializeCollection(collection),
    stored: { updatedAt: '1', content: serializeCollection(collection) },
    replaced: []
  });

const scratch = (request = {}) => {
  openScratch({ name: 'Orders', request, environmentId: 'e1' });
  return vi.mocked(openTab).mock.lastCall?.[1] as { collectionId: string; requestId: string };
};

beforeEach(() => {
  localStorage.clear();
  forgetCollection('c1');
  host.documents = [{ id: 'c1', name: 'C', content: '' }];
  host.openHostCloudDocumentTab.mockReset().mockImplementation((id: string) => {
    queueMicrotask(() => show(id, addRequest(emptyCollection(), { id: 'x', name: 'Orders' })));
  });
});

it('moves a request with its typed credential and its environment, and leaves nothing behind', async () => {
  const from = scratch({ url: 'https://a.test' });
  const place = { collectionId: from.collectionId, itemId: from.requestId };
  changeCredential(place, { kind: 'bearer', token: '' }, 'sk-live-1');
  await saveScratchTo(from, 'c1');

  const saved = getOpenCollection('c1')?.collection;
  expect(saved?.items).toHaveLength(2);
  expect(saved?.items[1]).toMatchObject({
    id: from.requestId,
    request: { url: 'https://a.test', auth: { kind: 'bearer', token: '' } }
  });
  expect(saved?.items[1].name).not.toBe('Orders');
  expect(hasHeldCredentials('c1', from.requestId)).toBe(true);
  expect(getCollectionView('c1').environmentId).toBe('e1');
  expect(getOpenCollection(from.collectionId)).toBeUndefined();
  expect(localStorage.getItem(`darang:http:request:${from.collectionId}`)).toBeNull();
  expect(tabs.showInCollection).toHaveBeenCalledWith('c1', from.requestId);
});

it('keeps the environment a collection has, and the request when there is no collection', async () => {
  const from = scratch({ url: 'https://a.test' });
  await expect(saveScratchTo(from, 'gone')).rejects.toThrow('no longer exists');
  expect(getOpenCollection(from.collectionId)).toBeDefined();
  chooseEnvironment('c1', 'own');
  await saveScratchTo(from, 'c1');
  expect(getCollectionView('c1').environmentId).toBe('own');
});

it('asks before a tab is closed whose request has only a sign-in', () => {
  const from = scratch();
  expect(isScratchWorthKeeping(from.collectionId)).toBe(false);
  const place = { collectionId: from.collectionId, itemId: from.requestId };
  changeCredential(place, { kind: 'bearer', token: '' }, 'sk-live-1');
  expect(isScratchWorthKeeping(from.collectionId)).toBe(true);
});

it('opens a request also when the device has no room to remember it', () => {
  vi.stubGlobal('localStorage', {
    setItem: () => {
      throw new Error('disk full');
    }
  });
  try {
    const from = scratch();
    expect(getOpenCollection(from.collectionId)?.saveError).toBe('disk full');
  } finally {
    vi.unstubAllGlobals();
  }
});
