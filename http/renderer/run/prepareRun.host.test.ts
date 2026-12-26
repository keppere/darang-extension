// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';

const { httpApi, confirm, ensureScriptsAllowed } = vi.hoisted(() => ({
  httpApi: { addSecrets: vi.fn(), listEnvironments: vi.fn() },
  confirm: vi.fn(),
  ensureScriptsAllowed: vi.fn()
}));
vi.mock('../http.api', () => ({ httpApi }));
vi.mock('../request/scripts/allowScripts', () => ({ ensureScriptsAllowed }));
vi.mock('@host/renderer/uiState', () => ({ hostDialogs: { confirm } }));
vi.mock('@host/renderer/ipc', () => ({
  onExtensionEvent: () => () => undefined,
  extensionIpcAvailable: () => true
}));

import type { HttpCollection } from '@ext/http/shared/collection.types';
import { emptyCollection, serializeCollection } from '@ext/http/shared/collectionDocument';
import { chooseItemEnvironment, editRequest } from '@ext/http/shared/collectionEdits';
import { newRequestItem, placeRequest } from '@ext/http/shared/singleRequests';
import {
  editCollection,
  getOpenCollection,
  showCollection
} from '../collections/collections.store';
import { chooseEnvironment } from '../collections/collectionViews.store';
import { useEnvironmentsStore } from '../environments.store';
import {
  changeCredential,
  dropHeldCredentials,
  hasHeldCredentials
} from '../request/heldCredentials.store';
import { prepareRun } from './prepareRun';

const environment = (id: string, tag = 'development') => ({
  id,
  name: id,
  baseUrl: '',
  environment: tag,
  variables: [],
  secrets: []
});
const list = (...environments: unknown[]) => {
  httpApi.listEnvironments.mockResolvedValue(environments);
  useEnvironmentsStore.setState({ environments: environments as never, hasLoaded: true });
};
const start = () =>
  prepareRun(
    { collectionId: 'c1' },
    {
      excludedIds: new Set(),
      options: { iterations: 1, delayMs: 0, stopsAtFailure: false } as never
    }
  );
const collection = () => getOpenCollection('c1')?.collection;
/** While a question is open: the one about scripts, which is always asked here. */
const whileAsked = (change: () => void) =>
  ensureScriptsAllowed.mockImplementation(() => {
    change();
    return Promise.resolve(true);
  });

beforeEach(() => {
  vi.clearAllMocks();
  dropHeldCredentials('c1');
  confirm.mockResolvedValue(true);
  ensureScriptsAllowed.mockResolvedValue(true);
  httpApi.addSecrets.mockImplementation(({ secrets }: { secrets: { name: string }[] }) =>
    Promise.resolve(secrets.map(({ name }) => name))
  );
  list(environment('dev'), environment('live', 'production'));
  chooseEnvironment('c1', 'dev');
  const shown: HttpCollection = {
    ...['r1', 'r2'].reduce(
      (all, id) =>
        placeRequest(
          all,
          newRequestItem(id, { name: id, request: { url: '/x', auth: { kind: 'inherit' } } })
        ),
      emptyCollection()
    ),
    auth: { kind: 'bearer', token: '' },
    variables: [{ id: 'v', name: 'host', value: 'a.test' }]
  };
  const content = serializeCollection(shown);
  showCollection('c1', {
    name: 'C',
    collection: shown,
    saved: shown,
    baseText: content,
    stored: { updatedAt: '1', content },
    replaced: []
  });
});

const typeToken = () =>
  changeCredential({ collectionId: 'c1' }, { kind: 'bearer', token: '' }, 'typed');

it('runs with the reference to a credential that was typed for all of its requests', async () => {
  typeToken();
  const run = await start();
  expect(httpApi.addSecrets).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ environmentId: 'dev' })
  );
  const tokens = run?.requests.map(({ request }) => request.auth);
  expect(tokens).toHaveLength(2);
  expect(JSON.stringify(tokens)).toMatch(/\{\{.+\}\}.*\{\{.+\}\}/);
});

const url = (now: HttpCollection) => editRequest(now, 'r1', r => ({ ...r, url: '/other' }));
it.each<[string, (now: HttpCollection) => HttpCollection]>([
  ['its environment', now => chooseItemEnvironment(now, 'r1', 'live')],
  ['its URL', url],
  ['the sign-in it takes from the collection', now => ({ ...now, auth: { kind: 'none' } })],
  ['a variable', now => ({ ...now, variables: [{ id: 'v', name: 'host', value: 'b.test' }] })]
])('neither saves a credential nor runs once %s changed while it asked', async (_what, change) => {
  typeToken();
  whileAsked(() => editCollection('c1', change));
  await expect(start()).rejects.toThrow('changed');
  expect(httpApi.addSecrets).not.toHaveBeenCalled();
});

it('does not run once a request changed while the credential was saved', async () => {
  typeToken();
  httpApi.addSecrets.mockImplementationOnce(({ secrets }: { secrets: { name: string }[] }) => {
    editCollection('c1', url);
    return Promise.resolve(secrets.map(({ name }) => name));
  });
  await expect(start()).rejects.toThrow('changed');
  expect(collection()).toBeDefined();
});

it.each([
  ['became production', [environment('dev', 'production')]],
  ['is gone', []]
])('neither saves a credential nor runs once its environment %s', async (_what, environments) => {
  typeToken();
  whileAsked(() => list(...environments));
  await expect(start()).rejects.toThrow('changed');
  expect(httpApi.addSecrets).not.toHaveBeenCalled();
  expect(hasHeldCredentials('c1', 'r1')).toBe(true);
});
