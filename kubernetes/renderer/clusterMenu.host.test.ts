// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';

const { confirm, tunnelled } = vi.hoisted(() => ({
  confirm: vi.fn(async (_question: { message: string }) => false),
  tunnelled: [
    { id: 'd1', name: 'orders', route: {} },
    {
      id: 'e1',
      name: 'Staging API',
      route: { kubeTunnel: { clusterId: 'x1', namespace: 'shop', name: 'web' } }
    }
  ]
}));
vi.mock('@renderer/bridge/api', () => ({ api: {}, invoke: vi.fn() }));
vi.mock('./kube.api', () => ({ kubeApi: {} }));
vi.mock('@host/renderer/dialogs', () => ({ hostDialogs: { confirm } }));
vi.mock('./closeKubeCluster', () => ({}));
vi.mock('./openKubeCluster', () => ({}));
vi.mock('./openKubeTool', () => ({}));
vi.mock('@host/renderer/query', () => ({
  connectionsTunnelledThrough: (match: (config: object) => object | undefined) =>
    tunnelled.filter(({ route }) => match(route))
}));

import { useKubeStore } from './kube.store';
import { kubeClusterMenu } from './clusterMenu';

it('names what goes through it before it is deleted', async () => {
  useKubeStore.setState({ clusters: [{ id: 'x1', name: 'edge' }] as never });
  const remove = kubeClusterMenu('x1').find(item => 'danger' in item && item.danger);
  if (remove && 'onClick' in remove) remove.onClick?.();
  await vi.waitFor(() => expect(confirm).toHaveBeenCalled());
  const { message } = confirm.mock.calls[0][0];
  expect(message).toContain('Staging API connects through it');
  expect(message).not.toContain('orders');
});
