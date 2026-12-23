import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeResourceInfo, KubeTableResult } from '@ext/kubernetes/shared/types';

const bridge = vi.hoisted(() => ({ listResources: vi.fn() }));
vi.mock('./kube.api', () => ({ kubeApi: bridge }));

import { useKubeTreeStore } from './kubeTree.store';

const pods = {
  group: '',
  version: 'v1',
  resource: 'pods',
  kind: 'Pod',
  namespaced: true
} as KubeResourceInfo;
const table = (names: string[]): KubeTableResult =>
  ({ columns: [], rows: names.map(n => [n]), refs: names.map(name => ({ name })) }) as never;

beforeEach(() => {
  useKubeTreeStore.setState({ byCluster: {} });
  bridge.listResources.mockReset();
});

const nodes = {
  group: '',
  version: 'v1',
  resource: 'nodes',
  kind: 'Node',
  namespaced: false
} as KubeResourceInfo;

describe('load', () => {
  it('lists a cluster-scoped kind across the cluster even when one namespace is chosen (UAT K-18)', async () => {
    bridge.listResources.mockResolvedValue(table(['n1']));
    await useKubeTreeStore.getState().load('k1', nodes, 'shop');
    expect(bridge.listResources).toHaveBeenCalledWith(
      expect.objectContaining({ namespace: undefined })
    );
    expect(useKubeTreeStore.getState().byCluster.k1?.contents['core/nodes']).toMatchObject({
      status: 'ready'
    });
  });
});

describe('reloadLoaded', () => {
  it('lists the loaded kinds again, keeping the old rows on screen until the new ones arrive', async () => {
    bridge.listResources.mockResolvedValueOnce(table(['a', 'b']));
    await useKubeTreeStore.getState().load('k1', pods, 'shop');
    let finish: (value: KubeTableResult) => void = () => undefined;
    bridge.listResources.mockReturnValueOnce(new Promise(resolve => (finish = resolve)));

    useKubeTreeStore.getState().reloadLoaded('k1');
    expect(bridge.listResources).toHaveBeenCalledTimes(2);
    expect(bridge.listResources).toHaveBeenLastCalledWith(
      expect.objectContaining({ namespace: 'shop' })
    );
    // Quiet: still the old table, not a spinner.
    expect(useKubeTreeStore.getState().byCluster.k1?.contents['core/pods']).toMatchObject({
      status: 'ready'
    });
    finish(table(['a']));
    await vi.waitFor(() => {
      const kind = useKubeTreeStore.getState().byCluster.k1?.contents['core/pods'];
      expect(kind?.status === 'ready' && kind.table.rows).toEqual([['a']]);
    });
  });

  it('asks again for a kind still loading, and the newest answer wins', async () => {
    let first: (value: KubeTableResult) => void = () => undefined;
    bridge.listResources.mockReturnValueOnce(new Promise(resolve => (first = resolve)));
    void useKubeTreeStore.getState().load('k1', pods, undefined);
    bridge.listResources.mockResolvedValueOnce(table(['after-change']));
    useKubeTreeStore.getState().reloadLoaded('k1');
    await vi.waitFor(() => {
      const kind = useKubeTreeStore.getState().byCluster.k1?.contents['core/pods'];
      expect(kind?.status === 'ready' && kind.table.rows).toEqual([['after-change']]);
    });
    // The answer that was read before the change arrives late and is ignored.
    first(table(['before-change']));
    await Promise.resolve();
    const kind = useKubeTreeStore.getState().byCluster.k1?.contents['core/pods'];
    expect(kind?.status === 'ready' && kind.table.rows).toEqual([['after-change']]);
  });

  it('does nothing for a cluster whose tree was never opened', () => {
    useKubeTreeStore.getState().reloadLoaded('nope');
    expect(bridge.listResources).not.toHaveBeenCalled();
  });
});

describe('collapseAll', () => {
  it('closes every open row of the cluster and keeps what was loaded', async () => {
    bridge.listResources.mockResolvedValueOnce(table(['a']));
    const store = useKubeTreeStore.getState();
    store.expand('k1', 'g:workloads');
    store.expand('k1', 'k:core/pods', pods, undefined);
    store.expand('k2', 'g:workloads');
    await vi.waitFor(() =>
      expect(useKubeTreeStore.getState().byCluster.k1?.contents['core/pods']?.status).toBe('ready')
    );

    useKubeTreeStore.getState().collapseAll('k1');

    expect(useKubeTreeStore.getState().byCluster.k1?.expanded).toEqual([]);
    expect(useKubeTreeStore.getState().byCluster.k1?.contents['core/pods']).toBeDefined();
    // Another cluster's tree is its own.
    expect(useKubeTreeStore.getState().byCluster.k2?.expanded).toEqual(['g:workloads']);
  });
});

describe('loadApplications', () => {
  const deployment = (name: string) => ({
    kind: 'Deployment',
    metadata: {
      name,
      namespace: 'shop',
      labels: { 'app.kubernetes.io/instance': 'web' },
      creationTimestamp: '2026-01-01T00:00:00Z'
    },
    spec: { replicas: 1 },
    status: { replicas: 1, readyReplicas: 1 }
  });

  it('groups the workloads of all three kinds into applications when the row first opens', async () => {
    bridge.listResources.mockImplementation(({ key }: { key: { resource: string } }) =>
      key.resource === 'deployments'
        ? Promise.resolve({ ...table([]), objects: [deployment('api'), deployment('worker')] })
        : Promise.reject(new Error('forbidden'))
    );

    useKubeTreeStore.getState().expand('k1', 'p:applications', undefined, 'shop');

    await vi.waitFor(() =>
      expect(useKubeTreeStore.getState().byCluster.k1?.applications?.status).toBe('ready')
    );
    const held = useKubeTreeStore.getState().byCluster.k1?.applications;
    expect(held?.status === 'ready' && held.apps.map(a => [a.instance, a.workloads])).toEqual([
      ['web', '2 Deployments']
    ]);
    expect(bridge.listResources).toHaveBeenCalledTimes(3);
    expect(bridge.listResources).toHaveBeenCalledWith(
      expect.objectContaining({ namespace: 'shop', withObjects: true })
    );
  });

  it('says it is not allowed when no workload kind can be listed', async () => {
    bridge.listResources.mockRejectedValue(new Error('Forbidden'));
    await useKubeTreeStore.getState().loadApplications('k1', undefined);
    expect(useKubeTreeStore.getState().byCluster.k1?.applications).toEqual({
      status: 'error',
      error: 'Forbidden'
    });
  });
});
