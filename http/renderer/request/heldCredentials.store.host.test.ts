import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HttpAuth, HttpCollection, HttpField } from '@ext/http/shared/collection.types';

const { httpApi } = vi.hoisted(() => ({ httpApi: { addSecrets: vi.fn() } }));
vi.mock('../http.api', () => ({ httpApi }));

import { serializeCollection } from '@ext/http/shared/collectionDocument';
import { getOpenCollection, showCollection } from '../collections/collections.store';
import {
  changeCredential,
  changeHeaders,
  changeSignIn,
  dropHeldCredentials,
  hasHeldCredentials,
  saveCredential,
  saveHeldCredentials
} from './heldCredentials.store';

const place = { collectionId: 'c1', itemId: 'r1' };
const bearer = (token: string): HttpAuth => ({ kind: 'bearer', token });

function open(headers: HttpField[] = [], auth: HttpAuth = bearer('')): void {
  const collection: HttpCollection = {
    type: 'http-collection',
    version: 1,
    variables: [{ id: 'v1', name: 'apiToken', value: 'x' }],
    items: [
      { kind: 'folder', id: 'f1', name: 'Folder', auth: bearer('') },
      {
        kind: 'request',
        id: 'r1',
        parentId: 'f1',
        name: 'One',
        request: { method: 'GET', url: '', params: [], headers, auth }
      }
    ]
  };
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

const collection = (): HttpCollection => {
  const entry = getOpenCollection('c1');
  if (!entry) throw new Error('not open');
  return entry.collection;
};
const request = () => {
  const item = collection().items.find(({ id }) => id === 'r1');
  if (item?.kind !== 'request') throw new Error('no request');
  return item.request;
};
const text = (): string => serializeCollection(collection());

beforeEach(() => {
  dropHeldCredentials('c1');
  httpApi.addSecrets
    .mockReset()
    .mockImplementation(({ secrets }: { secrets: { name: string }[] }) =>
      Promise.resolve(secrets.map(({ name }) => `${name}_new`))
    );
  open();
});

describe('a typed credential', () => {
  it('is not in the collection before it is a secret, and is a reference after', async () => {
    changeCredential(place, bearer(''), 'sk-live-1');
    expect(text()).not.toContain('sk-live-1');
    expect(hasHeldCredentials('c1', 'r1')).toBe(true);

    await saveCredential(place, 'sign-in', 'e1');
    expect(httpApi.addSecrets).toHaveBeenCalledExactlyOnceWith({
      environmentId: 'e1',
      secrets: [expect.objectContaining({ value: 'sk-live-1' })],
      reservedNames: ['apiToken']
    });
    expect(request().auth).toEqual(bearer(expect.stringMatching(/^\{\{\w+_new\}\}$/) as string));
    expect(hasHeldCredentials('c1', 'r1')).toBe(false);
  });

  it('goes with a kind of sign-in that has no credential', () => {
    changeCredential(place, bearer(''), 'sk-live-1');
    changeSignIn(place, { kind: 'none' });
    expect(hasHeldCredentials('c1', 'r1')).toBe(false);
  });

  it('is still held when it could not be saved', async () => {
    httpApi.addSecrets.mockRejectedValueOnce(new Error('locked'));
    changeCredential(place, bearer(''), 'sk-live-1');
    await expect(saveCredential(place, 'sign-in', 'e1')).rejects.toThrow('locked');
    expect(hasHeldCredentials('c1', 'r1')).toBe(true);
    await saveCredential(place, 'sign-in', 'e1');
    expect(hasHeldCredentials('c1', 'r1')).toBe(false);
  });

  it('is not replaced by an older one that was being saved', async () => {
    const answer = Promise.withResolvers<string[]>();
    httpApi.addSecrets.mockReturnValueOnce(answer.promise);
    changeCredential(place, bearer(''), 'old');
    const saving = saveCredential(place, 'sign-in', 'e1');
    await vi.waitFor(() => expect(httpApi.addSecrets).toHaveBeenCalled());
    changeCredential(place, bearer(''), 'newer');
    answer.resolve(['token']);
    await saving;
    expect(request().auth).toEqual(bearer(''));
    expect(hasHeldCredentials('c1', 'r1')).toBe(true);
  });

  it('becomes one secret when it is saved twice at once', async () => {
    changeCredential(place, bearer(''), 'sk-live-1');
    await Promise.all([
      saveCredential(place, 'sign-in', 'e1'),
      saveHeldCredentials('c1', 'r1', 'e1')
    ]);
    expect(httpApi.addSecrets).toHaveBeenCalledOnce();
  });
});

describe('headers', () => {
  const header = (name: string, value: string): HttpField => ({ id: 'h1', name, value });

  it('are held back by their name, and stay so under any other until they are cleared', async () => {
    changeHeaders('c1', 'r1', [header('X-Note', 'abc')]);
    expect(request().headers).toEqual([header('X-Note', 'abc')]);
    changeHeaders('c1', 'r1', [header('X-Api-Key', 'abc')]);
    expect(request().headers).toEqual([header('X-Api-Key', '')]);
    for (const [name, value] of [
      ['X-Api-Ke', 'abc'],
      ['X-Acme', 'abc'],
      ['X-Acme', 'abcd']
    ]) {
      changeHeaders('c1', 'r1', [header(name, value)]);
      expect(request().headers).toEqual([header(name, '')]);
    }
    await saveHeldCredentials('c1', 'r1', 'e1');
    expect(httpApi.addSecrets.mock.lastCall?.[0].secrets).toMatchObject([{ value: 'abcd' }]);
    expect(request().headers[0].value).toMatch(/^\{\{\w+_new\}\}$/);

    changeHeaders('c1', 'r1', [header('X-Acme', '')]);
    changeHeaders('c1', 'r1', [header('X-Acme', 'plain')]);
    expect(request().headers).toEqual([header('X-Acme', 'plain')]);
  });

  it('keep their scheme', async () => {
    changeHeaders('c1', 'r1', [header('Authorization', 'Token abc123')]);
    await saveCredential(place, 'header:h1', 'e1');
    expect(request().headers[0].value).toMatch(/^Token \{\{\w+_new\}\}$/);
  });

  it('leave a credential that was saved elsewhere alone until asked', async () => {
    open([header('X-Api-Key', 'from-elsewhere')]);
    changeHeaders('c1', 'r1', [
      { ...header('X-Api-Key', 'from-elsewhere'), description: 'Key' },
      { id: 'h2', name: 'Accept', value: 'text/plain' }
    ]);
    expect(request().headers[0]).toMatchObject({ value: 'from-elsewhere', description: 'Key' });
    await saveHeldCredentials('c1', 'r1', 'e1');
    expect(httpApi.addSecrets).not.toHaveBeenCalled();

    await saveCredential(place, 'header:h1', 'e1');
    expect(text()).not.toContain('from-elsewhere');
  });
});

it('saves what a request takes from its folder before it is sent, and nothing it does not take', async () => {
  changeCredential({ collectionId: 'c1', itemId: 'f1' }, bearer(''), 'of-the-folder');
  expect(hasHeldCredentials('c1', 'r1')).toBe(false);
  await saveHeldCredentials('c1', 'r1', 'e1');
  expect(httpApi.addSecrets).not.toHaveBeenCalled();

  changeSignIn(place, { kind: 'inherit' });
  expect(hasHeldCredentials('c1', 'r1')).toBe(true);
  await saveHeldCredentials('c1', 'r1', 'e1');
  expect(httpApi.addSecrets).toHaveBeenCalledOnce();
  expect(hasHeldCredentials('c1', 'r1')).toBe(false);
});

it('gives way to what another device saved in its place', () => {
  changeCredential(place, bearer(''), 'typed-here');
  changeHeaders('c1', 'r1', [{ id: 'h1', name: 'X-Api-Key', value: 'typed-here' }]);
  open([{ id: 'h1', name: 'X-Api-Key', value: '{{theirs}}' }], bearer('{{theirs}}'));
  expect(hasHeldCredentials('c1', 'r1')).toBe(false);
  open([], { kind: 'none' });
  expect(hasHeldCredentials('c1', 'r1')).toBe(false);
});

it('forgets only the items it is told to', () => {
  changeCredential(place, bearer(''), 'one');
  dropHeldCredentials('c1', new Set(['other']));
  expect(hasHeldCredentials('c1', 'r1')).toBe(true);
  dropHeldCredentials('c1', new Set(['r1']));
  expect(hasHeldCredentials('c1', 'r1')).toBe(false);
});
