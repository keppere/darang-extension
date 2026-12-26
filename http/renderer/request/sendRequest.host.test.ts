// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';

const { httpApi, confirm, ensureScriptsAllowed } = vi.hoisted(() => ({
  ensureScriptsAllowed: vi.fn(),
  httpApi: { addSecrets: vi.fn(), send: vi.fn(), listEnvironments: vi.fn() },
  confirm: vi.fn()
}));
vi.mock('../http.api', () => ({ httpApi }));
vi.mock('./scripts/allowScripts', () => ({ ensureScriptsAllowed }));
vi.mock('@host/renderer/uiState', () => ({ hostDialogs: { confirm } }));
vi.mock('@host/renderer/ipc', () => ({
  onExtensionEvent: () => () => undefined,
  extensionIpcAvailable: () => true
}));

import type { HttpCollection } from '@ext/http/shared/collection.types';
import { serializeCollection } from '@ext/http/shared/collectionDocument';
import { chooseItemEnvironment, editValues } from '@ext/http/shared/collectionEdits';
import { newRequestItem, placeRequest } from '@ext/http/shared/singleRequests';
import { emptyCollection } from '@ext/http/shared/collectionDocument';
import { editCollection, showCollection } from '../collections/collections.store';
import { chooseEnvironment } from '../collections/collectionViews.store';
import { useEnvironmentsStore } from '../environments.store';
import { changeCredential, dropHeldCredentials } from './heldCredentials.store';
import { sendRequest } from './sendRequest';

const ref = { collectionId: 'c1', requestId: 'r1' };
const host = (value: string) => ({ id: 'v1', name: 'host', value });
const environments = ['dev', 'live', 'other'].map(id => ({
  id,
  name: id,
  baseUrl: '',
  environment: 'production',
  asksBeforeChanges: true,
  variables: [],
  secrets: []
}));

function show(collection: HttpCollection): void {
  const content = serializeCollection(collection);
  showCollection('c1', {
    name: 'C',
    collection,
    saved: collection,
    baseText: content,
    stored: { updatedAt: '1', content },
    replaced: []
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  ensureScriptsAllowed.mockResolvedValue(true);
  dropHeldCredentials('c1');
  httpApi.listEnvironments.mockResolvedValue(environments);
  httpApi.addSecrets.mockImplementation(({ secrets }: { secrets: { name: string }[] }) =>
    Promise.resolve(secrets.map(({ name }) => name))
  );
  httpApi.send.mockResolvedValue({ kind: 'cancelled' });
  useEnvironmentsStore.setState({ environments: environments as never, hasLoaded: true });
  chooseEnvironment('c1', 'dev');
  const item = newRequestItem('r1', {
    request: { method: 'POST', url: '{{host}}/x' },
    environmentId: 'live',
    values: [host('')]
  });
  show(placeRequest(emptyCollection(), item));
  changeCredential({ collectionId: 'c1', itemId: 'r1' }, { kind: 'bearer', token: '' }, 'typed');
});

const whileAsked = (change: () => void) =>
  confirm.mockImplementation(() => {
    change();
    return Promise.resolve(true);
  });

it('saves a typed credential in the environment that was agreed to, and sends', async () => {
  confirm.mockResolvedValue(true);
  await sendRequest(ref);
  expect(httpApi.addSecrets).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ environmentId: 'live' })
  );
  expect(httpApi.send).toHaveBeenCalledOnce();
});

it.each(['other', undefined])(
  'saves it nowhere when the environment becomes %s while the question is open',
  async environmentId => {
    whileAsked(() => editCollection('c1', now => chooseItemEnvironment(now, 'r1', environmentId)));
    await sendRequest(ref);
    expect(confirm).toHaveBeenCalled();
    expect(httpApi.addSecrets).not.toHaveBeenCalled();
    expect(httpApi.send).not.toHaveBeenCalled();
  }
);

it('does not send once its environment became production while another question was open', async () => {
  const only = (tag: string) => [{ ...environments[1], environment: tag }];
  useEnvironmentsStore.setState({ environments: only('development') as never });
  httpApi.listEnvironments.mockResolvedValue(only('development'));
  ensureScriptsAllowed.mockImplementationOnce(() => {
    useEnvironmentsStore.setState({ environments: only('production') as never });
    return Promise.resolve(true);
  });
  await sendRequest(ref);
  expect(ensureScriptsAllowed).toHaveBeenCalled();
  expect(httpApi.addSecrets).not.toHaveBeenCalled();
  expect(httpApi.send).not.toHaveBeenCalled();
});

it('does not send with an empty value that another device made a reference meanwhile', async () => {
  whileAsked(() => editCollection('c1', now => editValues(now, 'r1', [host('{{elsewhere}}')])));
  await sendRequest(ref);
  expect(httpApi.send).not.toHaveBeenCalled();
});

it('does not send with one that changed while the credential was saved', async () => {
  confirm.mockResolvedValue(true);
  httpApi.addSecrets.mockImplementationOnce(({ secrets }: { secrets: { name: string }[] }) => {
    editCollection('c1', now => editValues(now, 'r1', [host('{{elsewhere}}')]));
    return Promise.resolve(secrets.map(({ name }) => name));
  });
  await sendRequest(ref);
  expect(httpApi.addSecrets).toHaveBeenCalled();
  expect(httpApi.send).not.toHaveBeenCalled();
});
