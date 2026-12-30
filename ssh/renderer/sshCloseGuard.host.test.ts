// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExtensionTabRef } from '@host/renderer/tabKinds';

const confirm = vi.hoisted(() => vi.fn());
vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  w.window.electron = new Proxy({}, { get: () => ({}) });
});
vi.mock('@host/renderer/uiState', () => ({ hostDialogs: { confirm } }));

import { useSshStore } from './ssh.store';
import { guardSshClose } from './sshCloseGuard';

const terminal = (id: string): ExtensionTabRef =>
  ({
    tabId: id,
    title: 'Terminal',
    kind: 'ssh-terminal',
    payload: { hostId: 'h1', sessionId: `s-${id}` }
  }) as ExtensionTabRef;

const connected = (...ids: string[]) =>
  useSshStore.setState({
    hosts: [{ id: 'h1', name: 'Web' }] as never,
    sessions: Object.fromEntries(
      ids.map(id => [`s-${id}`, { hostId: 'h1', status: { state: 'ready' } }])
    ) as never
  });

describe('guardSshClose', () => {
  beforeEach(() => confirm.mockReset().mockResolvedValue(false));

  it('says that closing the last terminal disconnects', async () => {
    connected('a');
    expect(guardSshClose([terminal('a')], vi.fn())).toBe(true);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(confirm.mock.calls[0][0]).toMatchObject({
      title: 'Disconnect Web?',
      confirmText: 'Disconnect'
    });
  });

  it('says that the host stays connected when another terminal is open', async () => {
    connected('b', 'c');
    expect(guardSshClose([terminal('b')], vi.fn())).toBe(true);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(confirm.mock.calls[0][0]).toMatchObject({
      title: 'Close this terminal of Web?',
      confirmText: 'Close'
    });
  });
});
