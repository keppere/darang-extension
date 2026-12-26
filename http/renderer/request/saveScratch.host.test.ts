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
import { addRequest, editRequestItem, editScript } from '@ext/http/shared/collectionEdits';
import { chooseEnvironment, getCollectionView } from '../collections/collectionViews.store';
import {
  editCollection,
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
  const scripted = scratch();
  editCollection(scripted.collectionId, now =>
    editScript(now, scripted.requestId, 'after', 'check()')
  );
  expect(isScratchWorthKeeping(scripted.collectionId)).toBe(true);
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

it('takes the checks, captured values, scripts and examples along, or leaves the request where it is', async () => {
  const from = scratch({ url: 'https://a.test' });
  const example = { id: 'e', name: 'E', status: 200, statusText: '', headers: [], body: 'x' };
  const lists = {
    checks: [{ kind: 'time' as const, id: 'k', expected: '1' }],
    captures: [{ kind: 'header' as const, id: 'c', variable: 'v', name: 'X' }],
    scripts: { before: { text: 'x()' } },
    examples: [example]
  };
  editCollection(from.collectionId, now =>
    editRequestItem(now, from.requestId, item => ({
      ...item,
      ...lists,
      examples: [{ ...example, body: 'x'.repeat(600_000) }]
    }))
  );
  expect(isScratchWorthKeeping(from.collectionId)).toBe(true);
  await expect(saveScratchTo(from, 'c1')).rejects.toThrow('512 KB');
  expect(getOpenCollection(from.collectionId)).toBeDefined();
  expect(getOpenCollection('c1')?.collection.items).toHaveLength(1);

  editCollection(from.collectionId, now =>
    editRequestItem(now, from.requestId, item => ({ ...item, ...lists }))
  );
  await saveScratchTo(from, 'c1');
  expect(getOpenCollection('c1')?.collection.items[1]).toMatchObject(lists);
});
