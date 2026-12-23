// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import { useKubeStore } from './kube.store';
import { useReReadOnRecovery } from './useReReadOnRecovery';

beforeEach(() => {
  vi.useFakeTimers();
  useKubeStore.setState({
    clusters: [{ id: 'c1', name: 'c1' } as never],
    connections: { c1: { state: 'connected' } },
    resources: {},
    scope: {}
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useReReadOnRecovery', () => {
  it('does NOT re-read when the cluster never went down', () => {
    const refresh = vi.fn();
    renderHook(() => useReReadOnRecovery('c1', refresh));

    // Stays ok, advance timer past 3 s
    act(() => {
      vi.advanceTimersByTime(5000);
    });

    expect(refresh).not.toHaveBeenCalled();
  });

  it('does NOT re-read when a cluster that was down is disconnected', () => {
    const refresh = vi.fn();
    renderHook(() => useReReadOnRecovery('c1', refresh, () => 0));
    act(() => {
      useKubeStore.getState().setReachability({ id: 'c1', ok: false, since: 1000 });
    });
    act(() => {
      useKubeStore.setState({ connections: {} });
    });
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('a new random function on every render does not lose the pending re-read', () => {
    const refresh = vi.fn();
    const { rerender } = renderHook(() => useReReadOnRecovery('c1', refresh, () => 0.5));
    act(() => {
      useKubeStore.getState().setReachability({ id: 'c1', ok: false, since: 1000 });
    });
    act(() => {
      useKubeStore.getState().setReachability({ id: 'c1', ok: true, since: 2000 });
    });
    rerender();
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('re-reads once within 3 s with an injected random when cluster recovers, and not twice', () => {
    const refresh = vi.fn();
    // Injected random returning 0.5 -> 0.5 * 3000 = 1500 ms delay
    const randomHalf = () => 0.5;

    renderHook(() => useReReadOnRecovery('c1', refresh, randomHalf));

    // Cluster goes down (ok: false)
    act(() => {
      useKubeStore.getState().setReachability({
        id: 'c1',
        ok: false,
        since: 1000,
        error: 'ECONNREFUSED'
      });
    });

    // Advance time while down: no refresh
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(refresh).not.toHaveBeenCalled();

    // Cluster recovers (ok: true)
    act(() => {
      useKubeStore.getState().setReachability({
        id: 'c1',
        ok: true,
        since: 5000
      });
    });

    // Advance 1000 ms (before 1500 ms): still not called
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(refresh).not.toHaveBeenCalled();

    // Advance another 500 ms (at 1500 ms): called once!
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(refresh).toHaveBeenCalledTimes(1);

    // Advance further (to 10000 ms): NOT called twice
    act(() => {
      vi.advanceTimersByTime(8500);
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
