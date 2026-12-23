// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./scopedClusters', () => ({ useScopedKubeClusters: () => [] }));
vi.mock('./kube.api', () => ({ kubeApi: {} }));

import { useKubeStore } from './kube.store';
import { useKubeTreeSet } from './useKubeTreeSet';

const loadResources = vi.fn();

beforeEach(() => {
  loadResources.mockReset().mockResolvedValue(undefined);
  useKubeStore.setState({ resources: {}, scope: {}, loadResources });
});
afterEach(cleanup);

describe('useKubeTreeSet effect dependencies', () => {
  it('asks each cluster once, however often it renders with a new array of the same ids', async () => {
    const { rerender } = renderHook(({ ids }) => useKubeTreeSet(ids), {
      initialProps: { ids: ['a', 'b'] }
    });
    rerender({ ids: ['a', 'b'] });
    // One cluster's answer arriving changes `resources`; it must not ask the others again.
    await act(async () => {
      useKubeStore.setState({ resources: { a: [] } });
    });
    rerender({ ids: ['a', 'b'] });
    expect(loadResources.mock.calls.map(c => c[0])).toEqual(['a', 'b']);
  });

  it('under <StrictMode> asks each cluster no more than twice and leaves a loaded one alone', async () => {
    renderHook(() => useKubeTreeSet(['a']), { wrapper: StrictMode });
    expect(loadResources.mock.calls.length).toBeLessThanOrEqual(2);
    loadResources.mockClear();
    await act(async () => {
      useKubeStore.setState({ resources: { a: [] } });
    });
    expect(loadResources).not.toHaveBeenCalled();
  });

  it('asks for a cluster added later, and only that one', () => {
    useKubeStore.setState({ resources: { a: [] } });
    const { rerender } = renderHook(({ ids }) => useKubeTreeSet(ids), {
      initialProps: { ids: ['a'] }
    });
    expect(loadResources).not.toHaveBeenCalled();
    rerender({ ids: ['a', 'b'] });
    expect(loadResources.mock.calls.map(c => c[0])).toEqual(['b']);
  });
});
