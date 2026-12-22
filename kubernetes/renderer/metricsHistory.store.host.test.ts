// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeMetrics, KubeMetricsRow } from '@ext/kubernetes/shared/types';

const ok = <T>(data: T) => Promise.resolve({ success: true, data });

(globalThis as unknown as { window: Record<string, unknown> }).window = {
  electron: {
    connection: {},
    sync: {
      clearTempOutput: () => ok(undefined),
      loadTabs: () => ok(null),
      saveTabs: () => ok(undefined),
      loadTempOutput: () => ok(null),
      saveTempOutput: () => ok(undefined)
    },
    query: { releaseSession: () => ok(undefined) }
  }
};

const metricsMock = vi.fn();

vi.mock('./kube.api', () => ({
  kubeApi: {
    metrics: (...args: unknown[]) => metricsMock(...args),
    disconnect: vi.fn(() => Promise.resolve())
  }
}));

const {
  _resetMetricsHistoryStore,
  belongsToScope,
  isForbiddenReason,
  scopeKey,
  seriesKey,
  useMetricsHistoryStore,
  useMetricsSeries
} = await import('./metricsHistory.store');
const { closeKubeCluster } = await import('./closeKubeCluster');
const { useTabsStore } = await import('@renderer/store/tabs.store');
const { useKubeStore } = await import('./kube.store');
const { renderHook, act } = await import('@testing-library/react');
const { StrictMode } = await import('react');

const nodeRow = (name: string, cpuMilli = 100, memoryBytes = 1024): KubeMetricsRow => ({
  name,
  cpuMilli,
  memoryBytes
});

const podRow = (
  name: string,
  namespace = 'default',
  cpuMilli = 50,
  memoryBytes = 512
): KubeMetricsRow => ({
  name,
  namespace,
  cpuMilli,
  memoryBytes
});

describe('metricsHistory.store', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    _resetMetricsHistoryStore();
    metricsMock.mockReset();
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
  });

  afterEach(() => {
    _resetMetricsHistoryStore();
    vi.useRealTimers();
  });

  it('one poller for two consumers of one scope; the last release stops it; a new request starts it again; document.hidden skips a tick and a visibility change reads at once', async () => {
    metricsMock.mockResolvedValue({
      kind: 'nodes',
      available: true,
      readAt: 1000,
      rows: [nodeRow('n1')]
    } as KubeMetrics);

    const store = useMetricsHistoryStore.getState();

    // Consumer 1 requests
    store.request('c1', { kind: 'nodes' });
    await Promise.resolve();
    expect(metricsMock).toHaveBeenCalledTimes(1);

    // Consumer 2 requests the same scope: poller is shared, no extra poll
    store.request('c1', { kind: 'nodes' });
    await Promise.resolve();
    expect(metricsMock).toHaveBeenCalledTimes(1);

    // Advance 15s: poller ticks once
    await vi.advanceTimersByTimeAsync(15_000);
    expect(metricsMock).toHaveBeenCalledTimes(2);

    // Consumer 1 releases: 1 consumer left, poller continues
    store.release('c1', { kind: 'nodes' });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(metricsMock).toHaveBeenCalledTimes(3);

    // Consumer 2 releases: 0 consumers left, poller stops
    store.release('c1', { kind: 'nodes' });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(metricsMock).toHaveBeenCalledTimes(3);

    // New request starts poller again
    store.request('c1', { kind: 'nodes' });
    await Promise.resolve();
    expect(metricsMock).toHaveBeenCalledTimes(4);

    // document.hidden skips the tick
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(metricsMock).toHaveBeenCalledTimes(4);

    // Visibility change reads at once
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    expect(metricsMock).toHaveBeenCalledTimes(5);

    store.release('c1', { kind: 'nodes' });
  });

  it('the ring bound (481 readings keep 480)', () => {
    const store = useMetricsHistoryStore.getState();
    const clusterId = 'c-ring';
    store.request(clusterId, { kind: 'nodes' });

    for (let i = 0; i < 481; i++) {
      store.recordRead(
        clusterId,
        { kind: 'nodes' },
        {
          kind: 'nodes',
          available: true,
          readAt: 10_000 + i * 15_000,
          rows: [nodeRow('n1', i, i)]
        }
      );
    }

    const cluster = useMetricsHistoryStore.getState().byCluster[clusterId];
    expect(cluster).toBeDefined();
    const series = cluster?.series.get('nodes:n1');
    expect(series).toBeDefined();
    expect(series).toHaveLength(480);
    // Oldest reading (i = 0) was evicted; index 0 has i = 1
    expect(series?.[0].cpuMilli).toBe(1);
    expect(series?.[0].at).toBe(10_000 + 1 * 15_000);
    // Newest reading has i = 480
    expect(series?.[479].cpuMilli).toBe(480);
    expect(series?.[479].at).toBe(10_000 + 480 * 15_000);

    store.release(clusterId, { kind: 'nodes' });
  });

  it('forgetting: an object missing from two reads of its own scope is dropped; the same object is kept while another scope is the only one read', () => {
    const store = useMetricsHistoryStore.getState();
    const clusterId = 'c-forget';
    store.request(clusterId, { kind: 'pods', namespace: 'ns-a' });
    store.request(clusterId, { kind: 'pods', namespace: 'ns-b' });

    // Poll 1 of ns-a: p1 and p2 present
    store.recordRead(
      clusterId,
      { kind: 'pods', namespace: 'ns-a' },
      {
        kind: 'pods',
        available: true,
        readAt: 1000,
        rows: [podRow('p1', 'ns-a'), podRow('p2', 'ns-a')]
      }
    );
    let cluster = useMetricsHistoryStore.getState().byCluster[clusterId]!;
    expect(cluster.series.has('pods:ns-a/p1')).toBe(true);
    expect(cluster.series.has('pods:ns-a/p2')).toBe(true);

    // Poll 2 of ns-a: p2 missing (1st miss) -> still kept!
    store.recordRead(
      clusterId,
      { kind: 'pods', namespace: 'ns-a' },
      {
        kind: 'pods',
        available: true,
        readAt: 2000,
        rows: [podRow('p1', 'ns-a')]
      }
    );
    cluster = useMetricsHistoryStore.getState().byCluster[clusterId]!;
    expect(cluster.series.has('pods:ns-a/p2')).toBe(true);

    // Poll of ns-b: p3 present. Scope ns-a was NOT read, so p2 must be KEPT!
    store.recordRead(
      clusterId,
      { kind: 'pods', namespace: 'ns-b' },
      {
        kind: 'pods',
        available: true,
        readAt: 3000,
        rows: [podRow('p3', 'ns-b')]
      }
    );
    cluster = useMetricsHistoryStore.getState().byCluster[clusterId]!;
    expect(cluster.series.has('pods:ns-a/p2')).toBe(true);
    expect(cluster.series.has('pods:ns-b/p3')).toBe(true);

    // Poll 3 of ns-a: p2 missing for second consecutive poll of its own scope -> dropped!
    store.recordRead(
      clusterId,
      { kind: 'pods', namespace: 'ns-a' },
      {
        kind: 'pods',
        available: true,
        readAt: 4000,
        rows: [podRow('p1', 'ns-a')]
      }
    );
    cluster = useMetricsHistoryStore.getState().byCluster[clusterId]!;
    expect(cluster.series.has('pods:ns-a/p1')).toBe(true);
    expect(cluster.series.has('pods:ns-a/p2')).toBe(false);
    expect(cluster.series.has('pods:ns-b/p3')).toBe(true);

    store.release(clusterId, { kind: 'pods', namespace: 'ns-a' });
    store.release(clusterId, { kind: 'pods', namespace: 'ns-b' });
  });

  it('forbidden cluster-wide pods fall back to the asked namespaces and retries the cluster-wide read only every 10th tick; forbidden nodes affect only that scope; no metrics-server stops the poller', async () => {
    const store = useMetricsHistoryStore.getState();
    const clusterId = 'c-forbidden';

    metricsMock.mockImplementation(async (req: { kind: string; namespace?: string }) => {
      if (req.kind === 'pods' && !req.namespace) {
        return {
          kind: 'pods',
          available: false,
          reason: 'This account may not read metrics.',
          readAt: 1000,
          rows: []
        };
      }
      if (req.kind === 'pods' && req.namespace === 'my-ns') {
        return {
          kind: 'pods',
          available: true,
          readAt: 1000,
          rows: [podRow('p1', 'my-ns')]
        };
      }
      if (req.kind === 'nodes') {
        return {
          kind: 'nodes',
          available: false,
          reason: 'This account may not read metrics.',
          readAt: 1000,
          rows: []
        };
      }
      return { kind: req.kind, available: false, readAt: 1000, rows: [] };
    });

    // Request cluster-wide pods AND my-ns pods
    store.request(clusterId, { kind: 'pods' });
    store.request(clusterId, { kind: 'pods', namespace: 'my-ns' });
    await vi.advanceTimersByTimeAsync(0);

    let cluster = useMetricsHistoryStore.getState().byCluster[clusterId]!;
    expect(cluster.clusterWideForbidden).toBe(true);
    // Cluster-wide scope is forbidden
    expect(cluster.scopes['pods']?.available).toBe(false);
    expect(cluster.scopes['pods']?.reason).toContain('may not read metrics');
    // my-ns fell back and succeeded
    expect(cluster.scopes['pods:my-ns']?.available).toBe(true);
    expect(cluster.scopes['pods:my-ns']?.lastRows).toHaveLength(1);

    // Initial tick called cluster-wide pods + my-ns pods = 2 calls
    const initialCalls = metricsMock.mock.calls.length;
    expect(initialCalls).toBe(2);

    // Ticks 2 through 10: cluster-wide pods is skipped, only my-ns is polled!
    for (let tick = 2; tick <= 10; tick++) {
      await vi.advanceTimersByTimeAsync(15_000);
      const lastCall = metricsMock.mock.calls[metricsMock.mock.calls.length - 1];
      expect(lastCall[0]).toMatchObject({ kind: 'pods', namespace: 'my-ns' });
    }

    // Tick 11 (10th tick after initial): cluster-wide read is retried!
    await vi.advanceTimersByTimeAsync(15_000);
    const recentCalls = metricsMock.mock.calls.slice(-2);
    expect(recentCalls.some(c => c[0].kind === 'pods' && !c[0].namespace)).toBe(true);

    store.release(clusterId, { kind: 'pods' });
    store.release(clusterId, { kind: 'pods', namespace: 'my-ns' });

    // Forbidden nodes: affects only nodes scope, other scopes keep running
    _resetMetricsHistoryStore();
    metricsMock.mockReset();
    metricsMock.mockImplementation(async (req: { kind: string; namespace?: string }) => {
      if (req.kind === 'nodes') {
        return {
          kind: 'nodes',
          available: false,
          reason: 'This account may not read metrics.',
          readAt: 1000,
          rows: []
        };
      }
      return {
        kind: 'pods',
        available: true,
        readAt: 1000,
        rows: [podRow('p1', 'team-a')]
      };
    });

    store.request(clusterId, { kind: 'nodes' });
    store.request(clusterId, { kind: 'pods', namespace: 'team-a' });
    await vi.advanceTimersByTimeAsync(0);

    cluster = useMetricsHistoryStore.getState().byCluster[clusterId]!;
    expect(cluster.scopes['nodes']?.available).toBe(false);
    expect(cluster.scopes['nodes']?.reason).toContain('may not read metrics');
    expect(cluster.scopes['pods:team-a']?.available).toBe(true);

    // Poller keeps running for pods!
    await vi.advanceTimersByTimeAsync(15_000);
    expect(metricsMock.mock.calls.length).toBeGreaterThan(2);

    store.release(clusterId, { kind: 'nodes' });
    store.release(clusterId, { kind: 'pods', namespace: 'team-a' });

    // No metrics-server stops the poller
    _resetMetricsHistoryStore();
    metricsMock.mockReset();
    metricsMock.mockResolvedValue({
      kind: 'nodes',
      available: false,
      reason: 'This cluster has no metrics-server, so there are no CPU or memory figures.',
      readAt: 1000,
      rows: []
    });

    store.request(clusterId, { kind: 'nodes' });
    store.request(clusterId, { kind: 'pods' });
    await vi.advanceTimersByTimeAsync(0);

    cluster = useMetricsHistoryStore.getState().byCluster[clusterId]!;
    expect(cluster.noMetricsServer).toBe(true);
    expect(cluster.scopes['nodes']?.available).toBe(false);
    expect(cluster.scopes['pods']?.available).toBe(false);

    const callCountAfterStop = metricsMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(30_000);
    // Poller stopped, no more calls!
    expect(metricsMock.mock.calls.length).toBe(callCountAfterStop);
  });

  it('forget(clusterId) clears and stops; closeKubeCluster calls it', async () => {
    metricsMock.mockResolvedValue({
      kind: 'nodes',
      available: true,
      readAt: 1000,
      rows: [nodeRow('n1')]
    });

    const store = useMetricsHistoryStore.getState();
    store.request('c-close', { kind: 'nodes' });
    await Promise.resolve();

    expect(useMetricsHistoryStore.getState().byCluster['c-close']).toBeDefined();

    // Directly call forget
    store.forget('c-close');
    expect(useMetricsHistoryStore.getState().byCluster['c-close']).toBeUndefined();

    // Advance time: no more calls made
    const calls = metricsMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(metricsMock.mock.calls.length).toBe(calls);

    // Test through closeKubeCluster
    store.request('c-close2', { kind: 'nodes' });
    await Promise.resolve();
    expect(useMetricsHistoryStore.getState().byCluster['c-close2']).toBeDefined();

    useKubeStore.setState(s => ({
      ...s,
      connections: { ...s.connections, 'c-close2': { state: 'connected' } }
    }));
    useTabsStore.setState({
      tabs: []
    });

    await closeKubeCluster('c-close2');
    expect(useMetricsHistoryStore.getState().byCluster['c-close2']).toBeUndefined();
  });
});

describe('pure helpers in store', () => {
  it('computes correct scopeKey and seriesKey', () => {
    expect(scopeKey({ kind: 'nodes' })).toBe('nodes');
    expect(scopeKey({ kind: 'pods' })).toBe('pods');
    expect(scopeKey({ kind: 'pods', namespace: 'prod' })).toBe('pods:prod');

    expect(seriesKey('nodes', { name: 'n1' })).toBe('nodes:n1');
    expect(seriesKey('pods', { namespace: 'prod', name: 'p1' })).toBe('pods:prod/p1');
    expect(seriesKey('pods', { name: 'p1' })).toBe('pods:p1');
  });

  it('determines scope membership accurately', () => {
    expect(belongsToScope('nodes:n1', { kind: 'nodes' })).toBe(true);
    expect(belongsToScope('pods:prod/p1', { kind: 'nodes' })).toBe(false);

    expect(belongsToScope('pods:prod/p1', { kind: 'pods' })).toBe(true);
    expect(belongsToScope('pods:dev/p1', { kind: 'pods' })).toBe(true);
    expect(belongsToScope('nodes:n1', { kind: 'pods' })).toBe(false);

    expect(belongsToScope('pods:prod/p1', { kind: 'pods', namespace: 'prod' })).toBe(true);
    expect(belongsToScope('pods:dev/p1', { kind: 'pods', namespace: 'prod' })).toBe(false);
  });

  it('detects forbidden reasons', () => {
    expect(isForbiddenReason('This account may not read metrics.')).toBe(true);
    expect(isForbiddenReason('User forbidden (403)')).toBe(true);
    expect(isForbiddenReason('Permission denied')).toBe(true);
    expect(isForbiddenReason('This cluster has no metrics-server')).toBe(false);
    expect(isForbiddenReason(undefined)).toBe(false);
  });
});

describe('useMetricsSeries hook', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    _resetMetricsHistoryStore();
    metricsMock.mockReset();
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
  });

  afterEach(() => {
    _resetMetricsHistoryStore();
    vi.useRealTimers();
  });

  it('asks for scope on mount and releases in cleanup with stable references until a read lands', async () => {
    metricsMock.mockResolvedValue({
      kind: 'nodes',
      available: true,
      readAt: 5000,
      rows: [nodeRow('n1', 200, 2048)]
    });

    const { result, rerender, unmount } = renderHook(() =>
      useMetricsSeries('c1', { kind: 'nodes' })
    );

    // Initial state before read lands
    expect(result.current.available).toBe(null);
    expect(result.current.version).toBe(0);
    const initialSeries = result.current.series;
    const initialKeys = result.current.keys;

    // Rerender without a read landing: references are stable
    rerender();
    expect(result.current.series).toBe(initialSeries);
    expect(result.current.keys).toBe(initialKeys);

    // Let read land
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(result.current.available).toBe(true);
    expect(result.current.version).toBe(1);
    expect(result.current.keys()).toContain('nodes:n1');
    expect(result.current.series('n1')).toEqual([{ at: 5000, cpuMilli: 200, memoryBytes: 2048 }]);
    expect(result.current.series('nodes:n1')).toEqual([
      { at: 5000, cpuMilli: 200, memoryBytes: 2048 }
    ]);

    // Rerender with no new read: references are stable
    const updatedSeries = result.current.series;
    rerender();
    expect(result.current.series).toBe(updatedSeries);

    unmount();
    const cluster = useMetricsHistoryStore.getState().byCluster['c1'];
    expect(cluster?.refCounts['nodes']).toBe(0);
  });

  it('under StrictMode mount-unmount-mount pair leaves exactly one live request and one poller', async () => {
    metricsMock.mockResolvedValue({
      kind: 'nodes',
      available: true,
      readAt: 1000,
      rows: []
    });

    const { unmount } = renderHook(() => useMetricsSeries('c-sm', { kind: 'nodes' }), {
      wrapper: StrictMode
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const cluster = useMetricsHistoryStore.getState().byCluster['c-sm'];
    // In StrictMode: mounted -> unmounted -> mounted.
    // Leaves exactly 1 live request:
    expect(cluster?.refCounts['nodes']).toBe(1);

    // And exactly one poller running: next 15s tick makes exactly 1 more call
    const callsAfterMount = metricsMock.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(metricsMock).toHaveBeenCalledTimes(callsAfterMount + 1);

    unmount();
    expect(useMetricsHistoryStore.getState().byCluster['c-sm']?.refCounts['nodes']).toBe(0);
  });
});
