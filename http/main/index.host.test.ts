import { expect, it, vi } from 'vitest';
import type { MainContext } from '@host/main/lifecycle';

vi.mock('./handlers', () => ({
  registerHttpHandlers: vi.fn(() => ({ cancelAll() {}, runner: {} }))
}));
vi.mock('./folder/folderHandlers', () => ({ registerFolderHandlers: vi.fn() }));
vi.mock('./mock/mockHandlers', () => ({ registerMockHandlers: vi.fn() }));
vi.mock('./mainEngine', () => ({ createMainEngine: vi.fn() }));
vi.mock('./environmentStore', () => ({ listEnvironments: vi.fn() }));

import { httpKindCore } from '../shared/kindCore';
import { httpShared } from '../shared';
import { httpMain } from './index';

it('registers the connection kind and the collection document', async () => {
  const kinds = vi.fn();
  const shared = vi.fn();
  const registerTools = vi.fn();
  await httpMain.activate({
    kinds: { register: kinds },
    shared: { register: shared },
    ai: { registerAccess: vi.fn(), registerTools },
    sessions: { onCloseAll: vi.fn() }
  } as unknown as MainContext);
  expect(kinds).toHaveBeenCalledWith({ core: httpKindCore });
  expect(shared).toHaveBeenCalledWith(httpShared);
  expect(registerTools.mock.calls[0][0].map(({ name }: { name: string }) => name)).toEqual([
    'http_requests',
    'http_send',
    'http_run',
    'http_live_messages'
  ]);
});
