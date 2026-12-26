// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudDocument } from '@shared/types/document.types';

const { sync, dialogs, listEnvironments } = vi.hoisted(() => ({
  sync: { createDocument: vi.fn(), updateDocument: vi.fn(), loadTabs: () => Promise.resolve(null) },
  dialogs: { alert: vi.fn(), confirm: vi.fn(), prompt: vi.fn() },
  listEnvironments: vi.fn()
}));
vi.mock('@renderer/bridge/api', () => ({
  api: { sync },
  invoke: (answer: unknown) => Promise.resolve(answer)
}));
vi.mock('@host/renderer/uiState', () => ({ hostDialogs: dialogs }));
vi.mock('@host/renderer/ipc', () => ({
  onExtensionEvent: () => () => undefined,
  extensionIpcAvailable: () => true
}));
vi.mock('../http.api', () => ({ httpApi: { listEnvironments } }));

import { getCloudSyncState } from '@host/renderer/cloudDocuments';
import { closeTabs, listTabs, openTab } from '@host/renderer/tabs';
import { registerTabKind } from '@host/renderer/tabKinds';
import { resetDocuments, setStoredDocuments } from '@host/renderer/testing/documents';
import type { HttpCollection, HttpVariable } from '@ext/http/shared/collection.types';
import {
  emptyCollection,
  parseCollection,
  serializeCollection
} from '@ext/http/shared/collectionDocument';
import {
  emptyDefaultCollection,
  newRequestItem,
  placeRequest,
  type NewRequest
} from '@ext/http/shared/singleRequests';
import { useCollectionsStore } from '../collections/collections.store';
import { reconcileCollections } from '../collections/collectionSync';
import { REQUEST_TAB } from '../collections/collectionTabs';
import { chooseEnvironment, getCollectionView } from '../collections/collectionViews.store';
import { readCollection } from '../collections/storedCollections';
import { useEnvironmentsStore } from '../environments.store';
import { storedScratchIds, storeScratch } from '../request/scratch';
import {
  collectionTitle,
  defaultCollectionsOf,
  ensureDefaultCollection,
  isDefaultCollection
} from './defaultCollection';
import { moveRequest, moveRequestTo } from './moveRequest';
import { deleteOldRequest, moveOldRequests } from './moveOldRequests';
import { dropIfNeverFilled, openNewRequest } from './newRequest';

for (const id of ['http-collection', REQUEST_TAB] as const) {
  registerTabKind({
    id,
    title: id,
    component: vi.fn() as never,
    icon: () => null,
    persisted: true
  });
}

let clock = 0;
const documentOf = (id: string, collection: HttpCollection | string, name = id): CloudDocument => ({
  id,
  userId: 'u',
  name,
  type: 'http-collection',
  content: typeof collection === 'string' ? collection : serializeCollection(collection),
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: new Date(Date.UTC(2026, 0, 2) + ++clock * 1000).toISOString()
});
const documents = () => getCloudSyncState().documents;
const stored = (id: string): HttpCollection => {
  const parsed = parseCollection(documents().find(document => document.id === id)?.content ?? '');
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.collection;
};
const names = (id: string) => stored(id).items.map(({ name }) => name);
const tabs = () => listTabs(REQUEST_TAB).map(({ payload }) => payload);

/** A request as it used to be kept on the device. */
function keep(
  id: string,
  content: NewRequest,
  { variables = [], environmentId }: { variables?: HttpVariable[]; environmentId?: string } = {}
): string {
  const collectionId = `scratch:${id}`;
  storeScratch(
    collectionId,
    serializeCollection(
      placeRequest({ ...emptyCollection(), variables }, newRequestItem(id, content))
    )
  );
  if (environmentId) chooseEnvironment(collectionId, environmentId);
  return collectionId;
}

beforeEach(async () => {
  vi.clearAllMocks();
  await closeTabs(listTabs(REQUEST_TAB).map(({ tabId }) => tabId));
  localStorage.clear();
  for (const id of ['c', 'd', 'made']) chooseEnvironment(id, undefined);
  resetDocuments();
  setStoredDocuments([]);
  useCollectionsStore.setState({ open: {}, problems: {} });
  listEnvironments.mockResolvedValue([]);
  useEnvironmentsStore.setState({ environments: [], hasLoaded: true });
  sync.createDocument.mockImplementation((name: string, _type: string, content: string) =>
    documentOf('made', content, name)
  );
  sync.updateDocument.mockImplementation((id: string, _name: unknown, content: string) =>
    documentOf(id, content)
  );
});

describe('the default collection', () => {
  it('is made once, with the first request without a collection', async () => {
    const refs = await Promise.all([
      openNewRequest({ name: 'One' }),
      openNewRequest({ name: 'Two' })
    ]);
    expect(sync.createDocument).toHaveBeenCalledTimes(1);
    expect(isDefaultCollection('made')).toBe(true);
    expect(refs.map(({ collectionId }) => collectionId)).toEqual(['made', 'made']);
    expect(tabs()).toEqual(refs);
  });

  it('is the one with the lowest id where devices made several, and the others are numbered', async () => {
    setStoredDocuments([
      documentOf('b', emptyDefaultCollection()),
      documentOf('c', emptyCollection(), 'Shop'),
      documentOf('a', emptyDefaultCollection())
    ]);
    expect(await ensureDefaultCollection()).toBe('a');
    expect(sync.createDocument).not.toHaveBeenCalled();
    expect(defaultCollectionsOf(documents()).map(({ id }) => id)).toEqual(['a', 'b']);
    expect(['a', 'b', 'c'].map(id => collectionTitle({ id, name: 'Shop' }, documents()))).toEqual([
      'API Client',
      'API Client 2',
      'Shop'
    ]);
  });

  it('is no collection that only speaks of the mark', () => {
    const text = placeRequest(
      emptyCollection(),
      newRequestItem('r', { docs: { markdown: '"isDefault": true' } })
    );
    setStoredDocuments([documentOf('a', text), documentOf('b', '{"isDefault":true}')]);
    expect(defaultCollectionsOf(documents())).toEqual([]);
  });
});

describe('a new request', () => {
  it('goes when its tab closes and nothing was put into it, and stays otherwise', async () => {
    const empty = await openNewRequest();
    const filled = await openNewRequest({ request: { url: '/x' } });
    reconcileCollections();
    await dropIfNeverFilled(empty);
    await dropIfNeverFilled(filled);
    expect(names('made')).toEqual(['New request 2']);
  });

  it('is never dropped from a collection of the user', async () => {
    setStoredDocuments([documentOf('c', placeRequest(emptyCollection(), newRequestItem('r')))]);
    openTab(REQUEST_TAB, { collectionId: 'c', requestId: 'r' });
    reconcileCollections();
    await dropIfNeverFilled({ collectionId: 'c', requestId: 'r' });
    expect(names('c')).toHaveLength(1);
  });
});

describe('moving a request to a collection', () => {
  beforeEach(() => setStoredDocuments([documentOf('c', emptyCollection())]));

  it('takes its tab along, and removes it from where it was', async () => {
    const ref = await openNewRequest({ name: 'Orders', request: { url: '/orders' } });
    reconcileCollections();
    await moveRequestTo(ref, 'c');
    expect(names('c')).toEqual(['Orders']);
    expect(names('made')).toEqual([]);
    expect(tabs()).toEqual([{ collectionId: 'c', requestId: ref.requestId }]);
  });

  const environment = (id: string, tag = 'development', auth?: object) =>
    ({ id, name: id, baseUrl: '', environment: tag, variables: [], secrets: [], auth }) as never;
  const question = () => dialogs.confirm.mock.calls.map(([{ message }]) => message).join();

  it('asks when that takes it to production or away from it, and leaves it there on a no', async () => {
    useEnvironmentsStore.setState({
      environments: [environment('Dev'), environment('Live', 'production')]
    });
    const ref = await openNewRequest({ name: 'Orders' });
    chooseEnvironment('made', 'Dev');
    chooseEnvironment('c', 'Live');
    dialogs.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await moveRequestTo(ref, 'c');
    expect(question()).toContain('sent in Dev now. There it will be sent in Live, a production');
    expect(names('c')).toEqual([]);
    await moveRequestTo(ref, 'c');
    expect(names('c')).toEqual(['Orders']);
    expect(names('made')).toEqual([]);
  });

  it('gives its environment to the request alone when the collection has none chosen', async () => {
    useEnvironmentsStore.setState({ environments: [environment('Live', 'production')] });
    const ref = await openNewRequest({ name: 'Orders' });
    chooseEnvironment('made', 'Live');
    await moveRequestTo(ref, 'c');
    expect(dialogs.confirm).not.toHaveBeenCalled();
    expect(getCollectionView('c').environmentId).toBeUndefined();
    expect(stored('c').items).toMatchObject([{ environment: { environmentId: 'Live' } }]);
  });

  it('takes the variables along, but asks before one with a credential stays behind', async () => {
    const variables = [
      { id: 'v', name: 'page', value: '1' },
      { id: 'w', name: 'apiToken', value: 'abc' }
    ];
    const item = newRequestItem('r', { name: 'Orders' });
    setStoredDocuments([
      documentOf('c', emptyCollection()),
      documentOf('d', placeRequest({ ...emptyDefaultCollection(), variables }, item))
    ]);
    dialogs.confirm.mockResolvedValueOnce(true);
    await moveRequestTo({ collectionId: 'd', requestId: 'r' }, 'c');
    expect(question()).toContain('The variable "apiToken"');
    expect(stored('c').items).toMatchObject([{ environment: { values: [variables[0]] } }]);
  });

  it('says that its sign-in changes', async () => {
    const auth = { kind: 'bearer', token: '{{token}}' } as const;
    const item = newRequestItem('r', { name: 'Orders' });
    setStoredDocuments([
      documentOf('c', emptyCollection()),
      documentOf('d', placeRequest({ ...emptyDefaultCollection(), auth }, item))
    ]);
    dialogs.confirm.mockResolvedValueOnce(false);
    await moveRequestTo({ collectionId: 'd', requestId: 'r' }, 'c');
    expect(question()).toMatch(/Its sign-in changes.*bearer/);
    expect(names('c')).toEqual([]);
  });

  it('leaves it where it was when the collection cannot be stored', async () => {
    const ref = await openNewRequest({ name: 'Orders' });
    sync.updateDocument.mockRejectedValueOnce(new Error('disk full'));
    await moveRequestTo(ref, 'c');
    expect(dialogs.alert).toHaveBeenCalledWith(expect.objectContaining({ message: 'disk full' }));
    expect(names('made')).toEqual(['Orders']);
    expect(tabs()).toEqual([ref]);
  });
});

describe('the requests that were kept on the device', () => {
  it('are moved with what they had, and their tabs show the new place', async () => {
    const id = keep(
      'r1',
      { name: 'Orders', request: { url: '/orders?p={{page}}' } },
      {
        variables: [
          { id: 'v', name: 'page', value: '1' },
          { id: 'w', name: 'host', value: 'old.test' }
        ],
        environmentId: 'e1'
      }
    );
    listEnvironments.mockResolvedValue([
      { id: 'e1', baseUrl: 'https://{{host}}', variables: [{ name: 'host' }], secrets: [] }
    ]);
    useEnvironmentsStore.setState({ hasLoaded: false });
    openTab(REQUEST_TAB, { collectionId: id, requestId: 'r1' });
    await moveOldRequests();
    expect(stored('made').items).toMatchObject([
      {
        id: 'r1',
        name: 'Orders',
        environment: { environmentId: 'e1', values: [{ name: 'page', value: '1' }] }
      }
    ]);
    expect(storedScratchIds()).toEqual([]);
    expect(tabs()).toEqual([{ collectionId: 'made', requestId: 'r1' }]);
  });

  it('stay until the new place is stored, and a move that was interrupted makes no second copy', async () => {
    keep('r1', { name: 'Orders', request: { url: '/orders' } });
    sync.updateDocument.mockRejectedValueOnce(new Error('disk full'));
    await moveOldRequests();
    expect(storedScratchIds()).toEqual(['scratch:r1']);

    // Stored, and closed before the old copy was removed.
    const text = localStorage.getItem('darang:http:request:scratch:r1') ?? '';
    await moveOldRequests();
    storeScratch('scratch:r1', text);
    await moveOldRequests();
    expect(names('made')).toEqual(['Orders']);
    expect(storedScratchIds()).toEqual([]);
    await moveOldRequests();
    expect(names('made')).toEqual(['Orders']);
  });

  it.each<[string, NewRequest, HttpVariable[]]>([
    [
      'a header',
      { request: { headers: [{ id: 'h', name: 'Authorization', value: 'Bearer abc' }] } },
      []
    ],
    ['a sign-in', { request: { auth: { kind: 'bearer', token: 'abc' } } }, []],
    ['a body', { request: { body: { kind: 'json', text: '{"password":"hunter2"}' } } }, []],
    ['a variable', { request: { url: '/x' } }, [{ id: 'v', name: 'apiToken', value: 'abc' }]]
  ])('stay on the device with a credential in %s', async (_place, content, variables) => {
    keep('r1', { name: 'Orders', ...content }, { variables });
    keep('r2', { name: 'Clean', request: { url: '/x' } });
    await moveOldRequests();
    expect(storedScratchIds()).toEqual(['scratch:r1']);
    expect(names('made')).toEqual(['Clean']);
    const sent = JSON.stringify([sync.createDocument.mock.calls, sync.updateDocument.mock.calls]);
    expect(sent).not.toMatch(/abc|hunter2/);
  });

  it('are refused by the user’s own move as well, except for a variable they agree to leave out', async () => {
    keep('r1', { request: { auth: { kind: 'bearer', token: 'abc' } } });
    await moveRequestTo({ collectionId: 'scratch:r1', requestId: 'r1' });
    expect(dialogs.alert).toHaveBeenCalledOnce();
    expect(storedScratchIds()).toEqual(['scratch:r1']);

    keep('r2', { name: 'Two' }, { variables: [{ id: 'v', name: 'apiToken', value: 'abc' }] });
    dialogs.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await moveRequestTo({ collectionId: 'scratch:r2', requestId: 'r2' });
    expect(storedScratchIds()).toContain('scratch:r2');
    await moveRequestTo({ collectionId: 'scratch:r2', requestId: 'r2' });
    expect(storedScratchIds()).toEqual(['scratch:r1']);
    expect(stored('made').items).toMatchObject([{ name: 'Two', environment: { values: [] } }]);
  });

  it('are dropped when nothing was ever put into them', async () => {
    keep('r1', {});
    await moveOldRequests();
    expect(storedScratchIds()).toEqual([]);
    expect(sync.createDocument).not.toHaveBeenCalled();
  });

  it('keep an edit that was made while they were moved', async () => {
    const id = keep('r1', { name: 'Orders', request: { url: '/a' } });
    setStoredDocuments([documentOf('c', emptyCollection())]);
    sync.updateDocument.mockImplementationOnce(
      (target: string, _name: unknown, content: string) => {
        keep('r1', { name: 'Orders', request: { url: '/ab' } });
        return documentOf(target, content);
      }
    );
    await moveRequest({ collectionId: id, requestId: 'r1' }, 'c');
    expect(stored('c').items).toMatchObject([{ request: { url: '/ab' } }]);
  });

  it('wait for the user when the default collection would send them in production', async () => {
    useEnvironmentsStore.setState({
      environments: [{ id: 'p', name: 'Live', environment: 'production' }] as never
    });
    setStoredDocuments([documentOf('d', emptyDefaultCollection())]);
    chooseEnvironment('d', 'p');
    keep('r1', { name: 'Orders', request: { url: '/orders' } });
    await moveOldRequests();
    expect(storedScratchIds()).toEqual(['scratch:r1']);
    expect(names('d')).toEqual([]);
  });

  it('can be deleted', async () => {
    const id = keep('r1', { request: { auth: { kind: 'bearer', token: 'abc' } } });
    openTab(REQUEST_TAB, { collectionId: id, requestId: 'r1' });
    await deleteOldRequest(id);
    expect(storedScratchIds()).toEqual([]);
    expect(tabs()).toEqual([]);
    expect(readCollection(id)).toBeUndefined();
    expect(getCollectionView(id).environmentId).toBeUndefined();
  });
});
