// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, cleanup, act } from '@testing-library/react';

const kubeApi = vi.hoisted(() => ({
  object: vi.fn(),
  watchStart: vi.fn(),
  watchStop: vi.fn().mockResolvedValue(undefined),
  onWatchBatch: vi.fn((_cb: unknown) => () => {})
}));
vi.mock('./kube.api', () => ({ kubeApi }));

import { useKubeStore } from './kube.store';
import { useKubeObjectWatch } from './useKubeObjectWatch';

beforeEach(() => {
  vi.clearAllMocks();
  useKubeStore.setState({
    clusters: [{ id: 'c1', name: 'c1' } as never],
    connections: { c1: { state: 'connected' } },
    resources: {},
    scope: {}
  });
  kubeApi.object.mockResolvedValue(JSON.stringify({ metadata: { name: 'pod-1' } }));
  kubeApi.watchStart.mockResolvedValue({ watchId: 'w1' });
});
afterEach(cleanup);

describe('useKubeObjectWatch reachability', () => {
  it('reports live: false while unreachable even when watch was established', async () => {
    kubeApi.onWatchBatch.mockImplementation(() => {
      return () => {};
    });

    const { result } = renderHook(() =>
      useKubeObjectWatch('c1', {
        group: '',
        version: 'v1',
        resource: 'pods',
        name: 'pod-1'
      })
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.live).toBe(true);

    // Cluster becomes unreachable
    act(() => {
      useKubeStore.getState().setReachability({
        id: 'c1',
        ok: false,
        since: Date.now(),
        error: 'ECONNREFUSED'
      });
    });

    expect(result.current.live).toBe(false);

    // Cluster recovers
    act(() => {
      useKubeStore.getState().setReachability({
        id: 'c1',
        ok: true,
        since: Date.now()
      });
    });

    expect(result.current.live).toBe(true);
  });
});
