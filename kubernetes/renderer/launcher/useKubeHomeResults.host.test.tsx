// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeClusterConfig, KubeIndexHit } from '@ext/kubernetes/shared/types';

const mocks = vi.hoisted(() => ({
  hits: [] as unknown[],
  clusters: [] as unknown[],
  openCluster: vi.fn(),
  openHit: vi.fn()
}));
vi.mock('../useKubeSearch', () => ({ useKubeSearch: () => mocks.hits }));
vi.mock('../scopedClusters', () => ({ useScopedKubeClusters: () => mocks.clusters }));
vi.mock('../openKubeCluster', () => ({ openKubeCluster: mocks.openCluster }));
vi.mock('../openKubeHit', () => ({ openKubeHit: mocks.openHit, refOfHit: () => ({}) }));
vi.mock('../clusterMenu', () => ({ kubeClusterMenu: (id: string) => [{ label: `menu ${id}` }] }));
vi.mock('../objectMenu', () => ({
  kubeObjectMenu: () => [{ label: 'Open' }, { label: 'View YAML' }, { label: 'Delete' }]
}));
vi.mock('../kubeIcons', () => ({ KubeClusterIcon: () => null, KubeKindIcon: () => null }));

import { useKubeHomeResults } from './useKubeHomeResults';

const cluster: KubeClusterConfig = {
  id: 'k1',
  name: 'prod',
  kind: 'kubernetes',
  contextName: 'minikube',
  serverUrl: '',
  authKind: 'token',
  insecureSkipTlsVerify: false,
  credentialSource: 'sealed',
  readOnly: false
};
const hit: KubeIndexHit = {
  clusterId: 'k1',
  clusterName: 'prod',
  group: '',
  version: 'v1',
  resource: 'pods',
  kind: 'Pod',
  namespace: 'shop',
  name: 'api',
  indexedAt: Date.now()
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.clusters = [cluster];
  mocks.hits = [hit];
});

describe('useKubeHomeResults', () => {
  it('lists the clusters a text finds, then the objects, with keys a restored session can find again', () => {
    const { result } = renderHook(() => useKubeHomeResults('minikube'));
    expect(result.current.map(r => [r.key, r.section, r.badge, r.detail])).toEqual([
      ['kubeCluster:k1', 'Kubernetes', 'cluster', 'minikube'],
      ['kube:k1/core/pods/shop/api', 'Kubernetes', 'Pod', 'prod / shop']
    ]);
    expect(result.current[1].note).toMatch(/^indexed /);
    result.current[0].open();
    expect(mocks.openCluster).toHaveBeenCalledWith('k1');
    expect(result.current[0].menu()).toEqual([{ label: 'menu k1' }]);
  });

  it('opens an object through its cluster, from the row and from its menu', () => {
    const { result } = renderHook(() => useKubeHomeResults('api'));
    expect(result.current).toHaveLength(1);
    result.current[0].open();
    expect(mocks.openHit).toHaveBeenLastCalledWith(hit);
    const menu = result.current[0].menu();
    menu[1].onClick?.();
    expect(mocks.openHit).toHaveBeenLastCalledWith(hit, 'yaml');
    expect(menu[2]).toEqual({ label: 'Delete' });
  });

  it('lists no cluster with nothing typed', () => {
    mocks.hits = [];
    const { result } = renderHook(() => useKubeHomeResults(' '));
    expect(result.current).toEqual([]);
  });
});
