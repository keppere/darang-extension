// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeClusterConfig, KubeResourceInfo } from '@ext/kubernetes/shared/types';

const kubeApi = vi.hoisted(() => ({
  list: vi.fn(),
  add: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  connect: vi.fn(),
  disconnect: vi.fn(),
  discover: vi.fn(),
  indexRun: vi.fn()
}));
vi.mock('./kube.api', () => ({ kubeApi }));
vi.mock('@renderer/bridge/raw', () => ({
  // The extension bridge is there, so the store loads.
  rawApi: { ext: { invoke: () => undefined, on: () => () => {} } },
  invoke: vi.fn()
}));
vi.mock('@host/renderer/recentConnections', () => ({ forgetConnection: vi.fn() }));

import { scopeOf, useKubeStore } from './kube.store';
import { useKubeMetricsConfigStore } from './kubeMetricsConfig.store';

const cluster = (
  id: string,
  name = id,
  extra: Partial<KubeClusterConfig> = {}
): KubeClusterConfig => ({
  id,
  name,
  kind: 'kubernetes',
  contextName: 'ctx',
  serverUrl: 'https://x',
  authKind: 'token',
  insecureSkipTlsVerify: false,
  credentialSource: 'sealed',
  readOnly: false,
  ...extra
});

const info = (resource: string, group = ''): KubeResourceInfo => ({
  group,
  version: 'v1',
  resource,
  kind: resource,
  singular: resource,
  namespaced: true,
  verbs: ['list'],
  shortNames: []
});

beforeEach(() => {
  vi.clearAllMocks();
  kubeApi.disconnect.mockResolvedValue(undefined);
  useKubeStore.setState({ clusters: [], loaded: false, connections: {}, resources: {}, scope: {} });
});

describe('kube.store', () => {
  it("loads clusters by name, and shows none rather than someone else's when it cannot read them", async () => {
    kubeApi.list.mockResolvedValueOnce([cluster('b', 'zeta'), cluster('a', 'alpha')]);
    await useKubeStore.getState().load();
    expect(useKubeStore.getState().clusters.map(c => c.name)).toEqual(['alpha', 'zeta']);
    kubeApi.list.mockRejectedValueOnce(new Error('signed out'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await useKubeStore.getState().load();
    expect(useKubeStore.getState().clusters).toEqual([]);
  });

  it('is connected after a good connect, with the version, and reads what the cluster serves', async () => {
    kubeApi.connect.mockResolvedValue({ ok: true, serverVersion: 'v1.30', steps: [] });
    kubeApi.discover.mockResolvedValue([info('pods'), info('deployments', 'apps')]);
    useKubeStore.setState({ clusters: [cluster('k1')] });
    await useKubeStore.getState().connect('k1');
    expect(useKubeStore.getState().connections.k1).toEqual({
      state: 'connected',
      serverVersion: 'v1.30'
    });
    await vi.waitFor(() => expect(useKubeStore.getState().resources.k1).toHaveLength(2));
    // Pods come before deployments: the tree's order (benPocket's), not discovery's.
    expect(useKubeStore.getState().resources.k1.map(r => r.resource)).toEqual([
      'pods',
      'deployments'
    ]);
  });

  it('says why a connect failed, and that a credential plugin is waiting for approval, which is not an error', async () => {
    kubeApi.connect.mockResolvedValueOnce({
      ok: false,
      steps: [
        { id: 'api', label: 'API', state: 'error', detail: 'The cluster refused the connection.' }
      ]
    });
    await useKubeStore.getState().connect('k1');
    expect(useKubeStore.getState().connections.k1).toMatchObject({
      state: 'error',
      message: 'The cluster refused the connection.'
    });

    const pendingExec = { command: 'aws', args: [], env: [], hash: 'h' };
    kubeApi.connect.mockResolvedValueOnce({ ok: false, pendingExec, steps: [] });
    await useKubeStore.getState().connect('k2');
    expect(useKubeStore.getState().connections.k2).toMatchObject({
      state: 'disconnected',
      pendingExec
    });
  });

  it("forgets a removed cluster's connection and what it served", async () => {
    kubeApi.list.mockResolvedValue([]);
    useKubeStore.setState({
      connections: { k1: { state: 'connected' } },
      resources: { k1: [info('pods')] }
    });
    await useKubeStore.getState().remove('k1');
    expect(useKubeStore.getState().connections.k1).toBeUndefined();
    expect(useKubeStore.getState().resources.k1).toBeUndefined();
  });

  it('closes a connection whose credentials were replaced', async () => {
    kubeApi.update.mockResolvedValue(cluster('k1'));
    kubeApi.list.mockResolvedValue([]);
    useKubeStore.setState({ connections: { k1: { state: 'connected' } } });
    await useKubeStore
      .getState()
      .update({ id: 'k1', name: 'x', import: { handle: 'h', contextName: 'c' } });
    expect(kubeApi.disconnect).toHaveBeenCalledWith('k1');
    kubeApi.disconnect.mockClear();
    useKubeStore.setState({ connections: { k1: { state: 'connected' } } });
    await useKubeStore.getState().update({ id: 'k1', name: 'renamed' });
    expect(kubeApi.disconnect).not.toHaveBeenCalled();
  });

  it('does not bring a cluster back when it was closed or removed while it was working', async () => {
    let finish: (v: unknown) => void = () => undefined;
    kubeApi.connect.mockReturnValue(new Promise(resolve => (finish = resolve)));
    useKubeStore.setState({ clusters: [cluster('k1')] });
    const connecting = useKubeStore.getState().connect('k1');
    await useKubeStore.getState().disconnect('k1');
    finish({ ok: true, serverVersion: 'v1', steps: [] });
    await connecting;
    expect(useKubeStore.getState().connections.k1).toBeUndefined();

    kubeApi.discover.mockResolvedValue([info('pods')]);
    useKubeStore.setState({ clusters: [] });
    await useKubeStore.getState().loadResources('gone');
    expect(useKubeStore.getState().resources.gone).toBeUndefined();
  });

  it('refreshing a cluster reads discovery again and rebuilds its search index, even if that fails', async () => {
    kubeApi.list.mockResolvedValue([cluster('k1')]);
    await useKubeStore.getState().load();
    kubeApi.discover.mockResolvedValue([info('pods')]);
    kubeApi.indexRun.mockRejectedValueOnce(new Error('forbidden'));
    await expect(useKubeStore.getState().refresh('k1')).resolves.toBeUndefined();
    expect(kubeApi.discover).toHaveBeenCalledWith('k1', true);
    expect(kubeApi.indexRun).toHaveBeenCalledWith('k1');
  });

  it('forgets the namespace of a removed cluster', async () => {
    kubeApi.remove.mockResolvedValue(undefined);
    kubeApi.list.mockResolvedValue([]);
    useKubeStore.setState({ clusters: [cluster('k1')], scope: { k1: 'kube-system' } });
    await useKubeStore.getState().remove('k1');
    expect(useKubeStore.getState().scope.k1).toBeUndefined();
  });

  it('forgets metrics settings on remove, but keeps them on disconnect', async () => {
    kubeApi.remove.mockResolvedValue(undefined);
    kubeApi.disconnect.mockResolvedValue(undefined);
    kubeApi.list.mockResolvedValue([]);
    useKubeMetricsConfigStore.getState().set('k1', { source: 'prometheus' });

    // Disconnect keeps settings
    await useKubeStore.getState().disconnect('k1');
    expect(useKubeMetricsConfigStore.getState().get('k1').source).toBe('prometheus');

    // Remove forgets settings
    await useKubeStore.getState().remove('k1');
    expect(useKubeMetricsConfigStore.getState().byCluster['k1']).toBeUndefined();
  });

  describe('scopeOf', () => {
    it('is the namespace the user picked, else the one the cluster opens on, else everything', () => {
      const c = cluster('k1', 'k1', { defaultNamespace: 'payments' });
      expect(scopeOf(c, {})).toBe('payments');
      expect(scopeOf(c, { k1: 'checkout' })).toBe('checkout');
      // "All namespaces" is a choice too, and it is not forgotten for the default.
      expect(scopeOf(c, { k1: null })).toBeUndefined();
      expect(scopeOf(undefined, {})).toBeUndefined();
    });

    it('keeps "all namespaces" across a restart instead of falling back to the default', () => {
      useKubeStore.getState().setScope('k1', undefined);
      expect(useKubeStore.getState().scope.k1).toBeNull();
      expect(JSON.parse(localStorage.getItem('darang.kube.scope') ?? '{}')).toEqual({ k1: null });
    });
  });
});
