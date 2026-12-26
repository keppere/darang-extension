// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';

const { confirm, tunnelled } = vi.hoisted(() => ({
  confirm: vi.fn(async (_question: { message: string }) => false),
  tunnelled: [
    { id: 'd1', name: 'orders', route: {} },
    { id: 'e1', name: 'Staging API', route: { sshTunnel: { hostId: 'x1' } } }
  ]
}));
vi.mock('@renderer/bridge/api', () => ({ api: {}, invoke: vi.fn() }));
vi.mock('./ssh.api', () => ({ sshApi: {} }));
vi.mock('@host/renderer/tabs', () => ({ listTabs: () => [], closeTabs: vi.fn() }));
vi.mock('@host/renderer/uiState', () => ({ hostDialogs: { confirm } }));
vi.mock('./openSshTab', () => ({}));
vi.mock('./sshTabs', () => ({ SSH_TAB_KIND: {} }));
vi.mock('@host/renderer/query', () => ({
  connectionsTunnelledThrough: (match: (config: object) => object | undefined) =>
    tunnelled.filter(({ route }) => match(route))
}));

import { useSshStore } from './ssh.store';
import { deleteSshHost } from './sshHostMenu';

it('names what goes through it before it is deleted', async () => {
  useSshStore.setState({ hosts: [{ id: 'x1', name: 'edge' }] as never });
  await deleteSshHost('x1');
  await vi.waitFor(() => expect(confirm).toHaveBeenCalled());
  const { message } = confirm.mock.calls[0][0];
  expect(message).toContain('Staging API connects through it');
  expect(message).not.toContain('orders');
});
