// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, cleanup, act } from '@testing-library/react';

const kubeApi = vi.hoisted(() => ({
  listResources: vi.fn(),
  watchStart: vi.fn(),
  watchStop: vi.fn().mockResolvedValue(undefined),
  onWatchBatch: vi.fn((_cb: unknown) => () => {})
}));
vi.mock('./kube.api', () => ({ kubeApi }));

import { useKubeStore } from './kube.store';
import { useKubeList } from './useKubeList';

beforeEach(() => {
  vi.clearAllMocks();
  useKubeStore.setState({
    clusters: [{ id: 'c1', name: 'c1' } as never],
    connections: { c1: { state: 'connected' } },
    resources: {},
    scope: {}
  });
  kubeApi.listResources.mockResolvedValue({
    resource: { group: '', version: 'v1', resource: 'pods' },
    columns: [],
    rows: [],
    refs: []
  });
  kubeApi.watchStart.mockResolvedValue({ watchId: 'w1' });
});
afterEach(cleanup);

describe('useKubeList reachability', () => {
  it('reports live: false while cluster is unreachable, even when watch was established', async () => {
    kubeApi.onWatchBatch.mockImplementation(() => {
      return () => {};
    });

    const { result } = renderHook(() =>
      useKubeList({
        clusterId: 'c1',
        key: { group: '', version: 'v1', resource: 'pods' },
        enabled: true
      })
    );

    // Wait for initial load and watchStart
    await act(async () => {
      await Promise.resolve();
    });

    // Simulate watch established
    expect(result.current.live).toBe(true);

    // Cluster becomes unreachable
    act(() => {
      useKubeStore.getState().setReachability({
        id: 'c1',
        ok: false,
        since: Date.now(),
        error: 'timeout'
      });
    });

    // live should immediately report false
    expect(result.current.live).toBe(false);

    // Cluster recovers
    act(() => {
      useKubeStore.getState().setReachability({
        id: 'c1',
        ok: true,
        since: Date.now()
      });
    });

    // live reports true again
    expect(result.current.live).toBe(true);
  });
});
