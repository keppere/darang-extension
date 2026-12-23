// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeMetrics, KubeMetricsRow } from '@ext/kubernetes/shared/types';
import { useKubeMetrics } from './useKubeMetrics';
import { _resetMetricsHistoryStore, useMetricsHistoryStore } from './metricsHistory.store';
import { metricKey } from './metrics';

const metricsMock = vi.fn();

vi.mock('./kube.api', () => ({
  kubeApi: {
    metrics: (...args: unknown[]) => metricsMock(...args)
  }
}));

const nodeRow = (name: string, cpuMilli = 500, memoryBytes = 2 * 2 ** 30): KubeMetricsRow => ({
  name,
  cpuMilli,
  memoryBytes,
  allocatable: { cpuMilli: 4000, memoryBytes: 8 * 2 ** 30 }
});

const podRow = (
  name: string,
  namespace = 'shop',
  cpuMilli = 250,
  memoryBytes = 128 * 2 ** 20
): KubeMetricsRow => ({
  name,
  namespace,
  cpuMilli,
  memoryBytes
});

describe('useKubeMetrics', () => {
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

  it('turns off when kind is null or clusterId is empty', () => {
    const { result } = renderHook(() => useKubeMetrics('c1', null));
    expect(result.current.available).toBe(null);
    expect(result.current.rows.size).toBe(0);
    expect(result.current.totals).toEqual([]);
    expect(result.current.version).toBe(0);
    expect(metricsMock).not.toHaveBeenCalled();
  });

  it('returns the same shape as before for node callers (e.g. KubeOverviewTab)', async () => {
    metricsMock.mockResolvedValue({
      kind: 'nodes',
      available: true,
      readAt: 10_000,
      rows: [nodeRow('n1', 1000, 2048), nodeRow('n2', 500, 1024)]
    } as KubeMetrics);

    const { result, unmount } = renderHook(() => useKubeMetrics('c-nodes', 'nodes'));

    // Initial before read lands
    expect(result.current.available).toBe(null);
    expect(result.current.rows.size).toBe(0);
    expect(result.current.totals).toEqual([]);
    expect(result.current.version).toBe(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    // After read lands
    expect(result.current.available).toBe(true);
    expect(result.current.reason).toBeUndefined();
    expect(result.current.version).toBe(1);

    // KubeOverviewTab accesses rows and totals:
    expect(result.current.rows.size).toBe(2);
    expect(result.current.rows.get('n1')).toEqual(nodeRow('n1', 1000, 2048));
    expect(result.current.totals).toHaveLength(1);
    expect(result.current.totals[0]).toEqual({
      at: 10_000,
      cpuMilli: 1500,
      memoryBytes: 3072
    });

    // KubeObjectTab accesses history.samples:
    expect(result.current.history.samples('n1')).toEqual([
      { at: 10_000, cpuMilli: 1000, memoryBytes: 2048 }
    ]);

    unmount();
  });

  it('returns the same shape as before for pod callers (e.g. KubeListTab, KubeObjectTab)', async () => {
    metricsMock.mockResolvedValue({
      kind: 'pods',
      available: true,
      readAt: 20_000,
      rows: [podRow('api-1', 'shop', 200, 1024), podRow('db-1', 'shop', 400, 2048)]
    } as KubeMetrics);

    const { result, unmount } = renderHook(() => useKubeMetrics('c-pods', 'pods', 'shop'));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(result.current.available).toBe(true);
    expect(result.current.version).toBe(1);

    // KubeListTab accesses rows:
    expect(result.current.rows.size).toBe(2);
    expect(result.current.rows.get('shop/api-1')?.cpuMilli).toBe(200);

    // KubeObjectTab accesses metricKey(ref) and history.samples(usageKey):
    const key = metricKey({ namespace: 'shop', name: 'api-1' });
    expect(key).toBe('shop/api-1');
    expect(result.current.rows.get(key)?.memoryBytes).toBe(1024);
    expect(result.current.history.samples(key)).toEqual([
      { at: 20_000, cpuMilli: 200, memoryBytes: 1024 }
    ]);

    // Totals
    expect(result.current.totals).toEqual([{ at: 20_000, cpuMilli: 600, memoryBytes: 3072 }]);

    unmount();
  });

  it('handles unavailable / missing metrics-server correctly', async () => {
    metricsMock.mockResolvedValue({
      kind: 'pods',
      available: false,
      reason: 'This cluster has no metrics-server, so there are no CPU or memory figures.',
      readAt: 30_000,
      rows: []
    } as KubeMetrics);

    const { result, unmount } = renderHook(() => useKubeMetrics('c-no-ms', 'pods'));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(result.current.available).toBe(false);
    expect(result.current.reason).toContain('has no metrics-server');
    expect(result.current.rows.size).toBe(0);
    expect(result.current.totals).toEqual([]);

    unmount();
  });

  it('under <StrictMode> leaves exactly one live request and one poller', async () => {
    metricsMock.mockResolvedValue({
      kind: 'nodes',
      available: true,
      readAt: 1000,
      rows: [nodeRow('n1')]
    } as KubeMetrics);

    const { unmount } = renderHook(() => useKubeMetrics('c-strict', 'nodes'), {
      wrapper: StrictMode
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const cluster = useMetricsHistoryStore.getState().byCluster['c-strict'];
    // Exactly one live request remains in refCounts:
    expect(cluster?.refCounts['nodes']).toBe(1);

    // Exactly one poller running:
    const callsAfterMount = metricsMock.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    // Exactly 1 poll occurs on the next 15 s tick (not multiple pollers)
    expect(metricsMock).toHaveBeenCalledTimes(callsAfterMount + 1);

    unmount();
    expect(useMetricsHistoryStore.getState().byCluster['c-strict']?.refCounts['nodes']).toBe(0);
  });
});
