import { expect, it, vi } from 'vitest';
import type { MainContext } from '@host/main/lifecycle';

vi.mock('./handlers', () => ({ registerHttpHandlers: vi.fn(() => ({ cancelAll() {} })) }));
vi.mock('./mainEngine', () => ({ createMainEngine: vi.fn() }));

import { httpKindCore } from '../shared/kindCore';
import { httpShared } from '../shared';
import { httpMain } from './index';

it('registers the connection kind and the collection document', async () => {
  const kinds = vi.fn();
  const shared = vi.fn();
  await httpMain.activate({
    kinds: { register: kinds },
    shared: { register: shared },
    sessions: { onCloseAll: vi.fn() }
  } as unknown as MainContext);
  expect(kinds).toHaveBeenCalledWith({ core: httpKindCore });
  expect(shared).toHaveBeenCalledWith(httpShared);
});
