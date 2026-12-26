import { beforeEach, describe, expect, it, vi } from 'vitest';

const sealed = vi.hoisted(() => ({ rows: new Map<string, string>(), isLocked: false }));
vi.mock('@host/main/sealedConnections', () => ({
  requireUserId: async () => 'u1',
  connectionSecrets: {
    read: async (_user: string, id: string) => (sealed.isLocked ? undefined : sealed.rows.get(id)),
    write: async (_user: string, id: string, _name: string, value: string) => {
      if (!sealed.isLocked) sealed.rows.set(id, value);
      return !sealed.isLocked;
    },
    remove: (_user: string, id: string) => void sealed.rows.delete(id)
  }
}));

import { createTokenStore } from './tokenStore';

describe('createTokenStore', () => {
  beforeEach(() => {
    sealed.rows.clear();
    sealed.isLocked = false;
  });

  it('keeps a token for each sign-in of an environment, and the row goes with the last one', async () => {
    const store = createTokenStore();
    await Promise.all([
      store.save('e1', 'one', { accessToken: 'a' }),
      store.save('e1', 'two', { accessToken: 'b', refreshToken: 'r', expiresAt: 5 })
    ]);
    expect(await store.read('e1', 'one')).toMatchObject({ accessToken: 'a' });
    expect(await store.read('e1', 'two')).toEqual({
      accessToken: 'b',
      refreshToken: 'r',
      expiresAt: 5
    });
    expect(await store.read('e2', 'one')).toBeUndefined();
    await store.remove('e1', 'one');
    expect(await store.read('e1', 'two')).toMatchObject({ accessToken: 'b' });
    await store.remove('e1', 'two');
    expect(sealed.rows.size).toBe(0);
  });

  it('leaves what is stored alone while the master key is locked', async () => {
    const store = createTokenStore();
    await store.save('e1', 'one', { accessToken: 'a' });
    sealed.isLocked = true;
    await store.remove('e1', 'one');
    await expect(store.save('e1', 'two', { accessToken: 'b' })).rejects.toThrow('unlock');
    sealed.isLocked = false;
    expect(await store.read('e1', 'one')).toMatchObject({ accessToken: 'a' });
  });
});
