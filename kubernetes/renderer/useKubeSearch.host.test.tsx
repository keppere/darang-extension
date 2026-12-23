// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeIndexHit } from '@ext/kubernetes/shared/types';

const indexSearch = vi.fn();
vi.mock('./kube.api', () => ({
  kubeApi: { indexSearch: (...args: unknown[]) => indexSearch(...args) }
}));

import { useKubeStore } from './kube.store';
import { useKubeSearch } from './useKubeSearch';

const hit = { name: 'web' } as KubeIndexHit;

beforeEach(() => {
  vi.useFakeTimers();
  indexSearch.mockReset().mockResolvedValue([hit]);
  useKubeStore.setState({ clusters: [{ id: 'c1' } as never] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const settle = () => act(() => vi.advanceTimersByTimeAsync(200));

describe('useKubeSearch', () => {
  it('asks the index once per query, after a pause, also under <StrictMode>', async () => {
    renderHook(() => useKubeSearch('web'), { wrapper: StrictMode });
    expect(indexSearch).not.toHaveBeenCalled();
    await settle();
    expect(indexSearch).toHaveBeenCalledTimes(1);
  });

  it('keeps the last hits while a new query is typed, and drops them when the query is emptied', async () => {
    const { result, rerender } = renderHook(({ q }) => useKubeSearch(q), {
      initialProps: { q: 'web' }
    });
    await settle();
    expect(result.current).toEqual([hit]);
    rerender({ q: 'webs' });
    expect(result.current).toEqual([hit]);
    rerender({ q: '  ' });
    expect(result.current).toEqual([]);
    // Typing again does not bring the old hits back before the new answer.
    indexSearch.mockImplementation(() => new Promise(() => undefined));
    rerender({ q: 'api' });
    expect(result.current).toEqual([]);
  });

  it('asks nothing without a cluster', async () => {
    useKubeStore.setState({ clusters: [] });
    renderHook(() => useKubeSearch('web'));
    await settle();
    expect(indexSearch).not.toHaveBeenCalled();
  });
});
