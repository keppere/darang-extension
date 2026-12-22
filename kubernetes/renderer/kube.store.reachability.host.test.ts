// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeClusterConfig } from '@ext/kubernetes/shared/types';

const kubeApi = vi.hoisted(() => ({
  list: vi.fn(),
  add: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  connect: vi.fn(),
  disconnect: vi.fn(),
  discover: vi.fn(),
  indexRun: vi.fn(),
  reachabilityGet: vi.fn(),
  onReachability: vi.fn()
}));
vi.mock('./kube.api', () => ({ kubeApi }));
vi.mock('@renderer/bridge/raw', () => ({
  // The extension bridge is there, so the store loads.
  rawApi: { ext: { invoke: () => undefined, on: () => () => {} } },
  invoke: vi.fn()
}));
vi.mock('@renderer/utils/recentConnections', () => ({ forgetConnection: vi.fn() }));

import { useKubeStore, isClusterReachable, subscribeReachability } from './kube.store';

const cluster = (id: string, name = id): KubeClusterConfig => ({
  id,
  name,
  kind: 'kubernetes',
  contextName: 'ctx',
  serverUrl: 'https://x',
  authKind: 'token',
  insecureSkipTlsVerify: false,
  credentialSource: 'sealed',
  readOnly: false
});

beforeEach(() => {
  vi.clearAllMocks();
  kubeApi.disconnect.mockResolvedValue(undefined);
  kubeApi.remove.mockResolvedValue(undefined);
  kubeApi.list.mockResolvedValue([]);
  useKubeStore.setState({
    clusters: [cluster('k1')],
    loaded: true,
    connections: { k1: { state: 'connected', serverVersion: 'v1.30.0' } },
    resources: {},
    scope: {}
  });
});

describe('kube.store reachability', () => {
  it('treats unknown reachability as ok (absent = ok, no red flash at start-up)', () => {
    const conn = useKubeStore.getState().connections.k1;
    expect(conn?.reachable).toBeUndefined();
    expect(isClusterReachable(conn)).toBe(true);
  });

  it('sets and clears reachable when reachability events arrive', () => {
    // 1. Not reachable event arrives
    useKubeStore.getState().setReachability({
      id: 'k1',
      ok: false,
      since: 1700000000000,
      error: 'connection refused'
    });

    let conn = useKubeStore.getState().connections.k1;
    expect(conn?.reachable).toEqual({
      ok: false,
      since: 1700000000000,
      error: 'connection refused'
    });
    expect(isClusterReachable(conn)).toBe(false);

    // 2. Recovery event arrives (ok: true)
    useKubeStore.getState().setReachability({
      id: 'k1',
      ok: true,
      since: 1700000005000
    });

    conn = useKubeStore.getState().connections.k1;
    expect(conn?.reachable?.ok).toBe(true);
    expect(conn?.reachable?.error).toBeUndefined();
    expect(isClusterReachable(conn)).toBe(true);
  });

  it('drops reachable when cluster is removed', async () => {
    useKubeStore.getState().setReachability({
      id: 'k1',
      ok: false,
      since: 1700000000000,
      error: 'connection refused'
    });

    await useKubeStore.getState().remove('k1');
    expect(useKubeStore.getState().connections.k1).toBeUndefined();
  });

  it('drops reachable when cluster is disconnected', async () => {
    useKubeStore.getState().setReachability({
      id: 'k1',
      ok: false,
      since: 1700000000000,
      error: 'connection refused'
    });

    await useKubeStore.getState().disconnect('k1');
    expect(useKubeStore.getState().connections.k1).toBeUndefined();
  });

  it('asks reachabilityGet when connect succeeds so a new window does not start green', async () => {
    useKubeStore.setState({ connections: {} });
    kubeApi.connect.mockResolvedValue({
      ok: true,
      serverVersion: 'v1.30.0',
      steps: []
    });
    kubeApi.discover.mockResolvedValue([]);
    kubeApi.reachabilityGet.mockResolvedValue({
      id: 'k1',
      ok: false,
      since: 1700000000000,
      error: 'connection refused'
    });

    await useKubeStore.getState().connect('k1');

    expect(kubeApi.reachabilityGet).toHaveBeenCalledWith('k1');
    const conn = useKubeStore.getState().connections.k1;
    expect(conn?.state).toBe('connected');
    expect(conn?.reachable?.ok).toBe(false);
  });
});

describe('subscribeReachability', () => {
  it('keeps the one IPC listener until the last subscriber lets go, and each call has its own release', () => {
    const unlisten = vi.fn();
    kubeApi.onReachability.mockReset().mockReturnValue(unlisten);
    const first = subscribeReachability();
    const second = subscribeReachability();
    expect(kubeApi.onReachability).toHaveBeenCalledTimes(1);

    // what the main process pushes reaches the store
    const push = kubeApi.onReachability.mock.calls[0][0] as (s: unknown) => void;
    push({ id: 'k1', ok: false, since: 5, error: 'ECONNREFUSED' });
    expect(useKubeStore.getState().connections.k1?.reachable).toEqual({
      ok: false,
      since: 5,
      error: 'ECONNREFUSED'
    });

    second();
    second(); // releasing twice does nothing more
    expect(unlisten).not.toHaveBeenCalled();

    first();
    expect(unlisten).toHaveBeenCalledTimes(1);

    // a later subscriber listens again
    subscribeReachability()();
    expect(kubeApi.onReachability).toHaveBeenCalledTimes(2);
  });
});
