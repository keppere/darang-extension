// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HttpAuth, HttpCollection, HttpField } from '@ext/http/shared/collection.types';

const { httpApi } = vi.hoisted(() => ({ httpApi: { addSecrets: vi.fn() } }));
vi.mock('../http.api', () => ({ httpApi }));

import { serializeCollection } from '@ext/http/shared/collectionDocument';
import {
  chooseItemEnvironment,
  duplicateItem,
  findRequest
} from '@ext/http/shared/collectionEdits';
import {
  editCollection,
  getOpenCollection,
  showCollection
} from '../collections/collections.store';
import {
  changeCredential,
  changeHeaders,
  changeSignIn,
  changeValues,
  copyHeldCredentials,
  credentialTargets,
  dropHeldCredentials,
  forgottenCredential,
  hasHeldCredentials,
  saveCredential,
  saveHeldCredentials
} from './heldCredentials.store';

const place = { collectionId: 'c1', itemId: 'r1' };
/** As a send does it, with nothing changed since the user was asked. */
const saveHeld = (requestId: string) =>
  saveHeldCredentials('c1', requestId, 'e1', credentialTargets('c1', requestId, 'e1'));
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
  localStorage.clear();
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
    await Promise.all([saveCredential(place, 'sign-in', 'e1'), saveHeld('r1')]);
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
    await saveHeld('r1');
    expect(httpApi.addSecrets.mock.lastCall?.[0].secrets).toMatchObject([{ value: 'abcd' }]);
    expect(request().headers[0].value).toMatch(/^\{\{\w+_new\}\}$/);

    changeHeaders('c1', 'r1', [header('X-Acme', '')]);
    changeHeaders('c1', 'r1', [header('X-Acme', 'plain')]);
    expect(request().headers).toEqual([header('X-Acme', 'plain')]);
  });

  /** As a user types it. */
  const type = (name: string, value: string): void => {
    for (let i = 1; i <= value.length; i++) {
      changeHeaders('c1', 'r1', [header(name, value.slice(0, i))]);
    }
  };

  it.each([
    ['Authorization', 'Bearer {{x}}'],
    ['X-Api-Key', '{{x}}'],
    ['Cookie', 'session=']
  ])('are let go once %s holds no credential of its own: %s', async (name, value) => {
    type(name, value);
    expect(request().headers).toEqual([header(name, value)]);
    expect(hasHeldCredentials('c1', 'r1')).toBe(false);
    await saveHeld('r1');
    expect(httpApi.addSecrets).not.toHaveBeenCalled();
  });

  it('are let go when the variable comes from the button', () => {
    type('Authorization', 'Bearer ');
    expect(request().headers).toEqual([header('Authorization', '')]);
    changeHeaders('c1', 'r1', [header('Authorization', 'Bearer {{x}}')]);
    expect(request().headers).toEqual([header('Authorization', 'Bearer {{x}}')]);
  });

  it.each(['Bearer sk-1{{x}}', 'sk-1{{x}}', 'Bearer sk-1 {{x}}', 'sk-1 {{x}}'])(
    'stay held with a credential beside the variable: %s',
    value => {
      type('Authorization', value);
      expect(request().headers).toEqual([header('Authorization', '')]);
    }
  );

  it.each([
    ['Authorization', 'sk-1'],
    ['Authorization', 'sk-1 {{x}}'],
    // Under this name it reads as the name of a cookie without a value.
    ['Cookie', 'sk-1=']
  ])('reach no document while a name is retyped to %s: %s', (to, value) => {
    changeHeaders('c1', 'r1', [header('X-Api-Key', value)]);
    const from = 'X-Api-Key';
    const names = [
      ...Array.from(from, (_, i) => from.slice(0, from.length - 1 - i)),
      ...Array.from(to, (_, i) => to.slice(0, i + 1))
    ];
    for (const name of names) {
      changeHeaders('c1', 'r1', [header(name, value)]);
      expect(text()).not.toContain('sk-1');
    }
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
    await saveHeld('r1');
    expect(httpApi.addSecrets).not.toHaveBeenCalled();

    await saveCredential(place, 'header:h1', 'e1');
    expect(text()).not.toContain('from-elsewhere');
  });
});

it('saves what a request takes from its folder before it is sent, and nothing it does not take', async () => {
  changeCredential({ collectionId: 'c1', itemId: 'f1' }, bearer(''), 'of-the-folder');
  expect(hasHeldCredentials('c1', 'r1')).toBe(false);
  await saveHeld('r1');
  expect(httpApi.addSecrets).not.toHaveBeenCalled();

  changeSignIn(place, { kind: 'inherit' });
  expect(hasHeldCredentials('c1', 'r1')).toBe(true);
  await saveHeld('r1');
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

it('goes with a copy of a request, and so does what was forgotten', async () => {
  changeCredential(place, bearer(''), 'typed-here');
  changeHeaders('c1', 'r1', [{ id: 'h1', name: 'X-Api-Key', value: 'typed-too' }]);
  const { collection: copied, copyIds } = duplicateItem(collection(), 'r1', () => 'r2');
  editCollection('c1', () => copied);
  copyHeldCredentials('c1', copyIds);
  expect(hasHeldCredentials('c1', 'r2')).toBe(true);
  await saveHeld('r2');
  expect(httpApi.addSecrets).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      secrets: [
        expect.objectContaining({ value: 'typed-here' }),
        expect.objectContaining({ value: 'typed-too' })
      ]
    })
  );
  // The original still has its own.
  expect(hasHeldCredentials('c1', 'r1')).toBe(true);
});

it('forgets only the items it is told to', () => {
  changeCredential(place, bearer(''), 'one');
  dropHeldCredentials('c1', new Set(['other']));
  expect(hasHeldCredentials('c1', 'r1')).toBe(true);
  dropHeldCredentials('c1', new Set(['r1']));
  expect(hasHeldCredentials('c1', 'r1')).toBe(false);
});

describe('after a restart', () => {
  /** The module as the next start has it: nothing in memory, and what this device stored. */
  const restart = async () => {
    vi.resetModules();
    const store = await import('./heldCredentials.store');
    const collections = await import('../collections/collections.store');
    const entry = getOpenCollection('c1');
    if (entry) collections.showCollection('c1', entry);
    return store;
  };

  it.each([
    ['a password', { kind: 'basic', username: 'ada', password: '' }, 'The password that was typed'],
    ['a token', bearer(''), 'The token that was typed']
  ] as const)('knows %s it forgot, and stores nothing of it', async (_what, auth, said) => {
    open([], auth);
    changeCredential(place, auth, 'lost-1');
    expect(forgottenCredential('c1', 'r1')).toBeUndefined();
    expect(JSON.stringify({ ...localStorage })).not.toContain('lost-1');

    const next = await restart();
    expect(next.forgottenCredential('c1', 'r1')).toContain(said);
    next.changeCredential(place, auth, 'typed-again');
    expect(next.forgottenCredential('c1', 'r1')).toBeUndefined();
    next.changeCredential(place, auth, '');
    expect(next.forgottenCredential('c1', 'r1')).toBeUndefined();
  });

  it('knows a header, until its row is off, gone or filled in', async () => {
    const row: HttpField = { id: 'h1', name: 'X-Api-Key', value: 'lost-2' };
    open([], { kind: 'none' });
    changeHeaders('c1', 'r1', [row]);
    const next = await restart();
    const said = () => next.forgottenCredential('c1', 'r1');
    expect(said()).toContain('X-Api-Key');
    next.changeHeaders('c1', 'r1', [{ ...row, value: '', enabled: false }]);
    expect(said()).toBeUndefined();
    next.changeHeaders('c1', 'r1', [{ ...row, value: '' }]);
    expect(said()).toContain('X-Api-Key');
    next.changeHeaders('c1', 'r1', [{ ...row, value: '{{key}}' }]);
    expect(said()).toBeUndefined();
  });

  it('misses nothing of a header that is a scheme and a variable', async () => {
    for (const value of ['Bearer ', 'Bearer {{x}}']) {
      changeHeaders('c1', 'r1', [{ id: 'h1', name: 'Authorization', value }]);
    }
    const next = await restart();
    expect(next.forgottenCredential('c1', 'r1')).toBeUndefined();
    expect(text()).toContain('Bearer {{x}}');
  });

  it('knows the sign-in of a folder, for the requests that take it', async () => {
    changeCredential({ collectionId: 'c1', itemId: 'f1' }, bearer(''), 'lost-3');
    open([], { kind: 'inherit' });
    const next = await restart();
    expect(next.forgottenCredential('c1', 'r1')).toContain('takes its sign-in from');
    next.copyHeldCredentials('c1', new Map([['f1', 'f2']]));
    expect(JSON.stringify({ ...localStorage })).toContain('c1/f2');
  });

  it('lets go of the mark with another kind of sign-in, and with the row of a header', async () => {
    open([], bearer(''));
    changeCredential(place, bearer(''), 'lost-4');
    changeHeaders('c1', 'r1', [{ id: 'h1', name: 'X-Api-Key', value: 'lost-5' }]);
    const next = await restart();
    next.changeHeaders('c1', 'r1', []);
    next.changeSignIn(place, { kind: 'basic', username: 'key-as-name', password: '' });
    expect(next.forgottenCredential('c1', 'r1')).toBeUndefined();
    expect(localStorage).toHaveLength(0);
  });

  it('keeps what another window stored meanwhile', async () => {
    changeCredential(place, bearer(''), 'typed-here');
    const other = await restart();
    localStorage.clear();
    changeCredential(place, bearer(''), '');
    changeCredential(place, bearer(''), 'typed-here');
    other.changeCredential({ collectionId: 'c1', itemId: 'f1' }, bearer(''), 'typed-there');
    const stored = JSON.stringify({ ...localStorage });
    expect(stored).toContain('c1/r1');
    expect(stored).toContain('c1/f1');
  });

  it('misses nothing that was entered again in another window', async () => {
    open([], bearer(''));
    changeCredential(place, bearer(''), 'lost-6');
    const next = await restart();
    expect(next.forgottenCredential('c1', 'r1')).toBeDefined();
    const [key] = Object.keys(localStorage);
    localStorage.clear();
    window.dispatchEvent(new StorageEvent('storage', { key }));
    expect(next.forgottenCredential('c1', 'r1')).toBeUndefined();
    next.changeHeaders('c1', 'r1', [{ id: 'h1', name: 'X-Api-Key', value: 'typed-here' }]);
    expect(localStorage.getItem(key)).toBe('{"c1/r1":["header:h1"]}');
  });

  it('says nothing of a password that was left empty, or that is a secret now', async () => {
    const auth: HttpAuth = { kind: 'basic', username: 'ada', password: '' };
    open([], auth);
    expect((await restart()).forgottenCredential('c1', 'r1')).toBeUndefined();
    changeCredential(place, auth, 'kept');
    await saveHeld('r1');
    expect((await restart()).forgottenCredential('c1', 'r1')).toBeUndefined();
  });
});

describe('a value of the request itself', () => {
  const setOwn = (id: string, environmentId: string) =>
    editCollection('c1', now => chooseItemEnvironment(now, id, environmentId));

  it('is held back under the name of a credential, and refers to its secret after', async () => {
    changeHeaders('c1', 'r1', [{ id: 'h1', name: 'X-Api-Key', value: 'sk-header' }]);
    changeValues('c1', 'r1', [
      { id: 'v1', name: 'password', value: 'hunter2' },
      { id: 'v2', name: 'limit', value: '5' }
    ]);
    expect(text()).not.toContain('hunter2');
    expect(text()).toContain('"5"');
    expect(hasHeldCredentials('c1', 'r1')).toBe(true);

    await saveHeld('r1');
    const saved = httpApi.addSecrets.mock.calls.map(([change]) => change);
    expect(saved.flatMap(({ secrets }) => secrets.map(({ value }: HttpField) => value))).toEqual([
      'sk-header',
      'hunter2'
    ]);
    // A value that refers to its own name would never end.
    expect(saved[0].reservedNames).toContain('password');
    const item = findRequest(collection(), 'r1');
    expect(item?.environment?.values?.[0].value).toMatch(/^\{\{\w+_new\}\}$/);
    expect(hasHeldCredentials('c1', 'r1')).toBe(false);
  });

  it('is let go as a scheme and a variable, and held with more', () => {
    const own = () => findRequest(collection(), 'r1')?.environment?.values?.[0].value;
    const type = (value: string) => {
      for (let i = 1; i <= value.length; i++) {
        changeValues('c1', 'r1', [{ id: 'v1', name: 'token', value: value.slice(0, i) }]);
      }
    };
    type('Bearer {{x}}');
    expect(own()).toBe('Bearer {{x}}');
    expect(hasHeldCredentials('c1', 'r1')).toBe(false);
    type('Bearer sk-1{{x}}');
    expect(own()).toBe('');
    changeValues('c1', 'r1', [{ id: 'v1', name: 'toke', value: 'Bearer sk-1{{x}}' }]);
    expect(own()).toBe('');
  });

  it('goes to the environment of the item that holds it', async () => {
    setOwn('f1', 'folders');
    setOwn('r1', 'requests');
    changeSignIn(place, { kind: 'inherit' });
    changeCredential({ collectionId: 'c1', itemId: 'f1' }, bearer(''), 'sk-folder');
    changeHeaders('c1', 'r1', [{ id: 'h1', name: 'X-Api-Key', value: 'sk-header' }]);
    await saveHeld('r1');
    const where = httpApi.addSecrets.mock.calls.map(([change]) => [
      change.environmentId,
      change.secrets[0].value
    ]);
    expect(where.sort()).toEqual([
      ['folders', 'sk-folder'],
      ['requests', 'sk-header']
    ]);
  });
});
