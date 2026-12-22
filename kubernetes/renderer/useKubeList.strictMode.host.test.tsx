// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeTableResult, KubeWatchBatch } from '@ext/kubernetes/shared/types';
import { useKubeList, type UseKubeListOptions } from './useKubeList';

const listResourcesMock = vi.fn();
const watchStartMock = vi.fn();
const watchStopMock = vi.fn();
let batchListeners = 0;

vi.mock('./kube.api', () => ({
  kubeApi: {
    listResources: (...args: unknown[]) => listResourcesMock(...args),
    watchStart: (...args: unknown[]) => watchStartMock(...args),
    watchStop: (...args: unknown[]) => watchStopMock(...args),
    onWatchBatch: (_cb: (batch: KubeWatchBatch) => void) => {
      batchListeners++;
      return () => {
        batchListeners--;
      };
    }
  }
}));

const info = {
  group: 'apps',
  version: 'v1',
  resource: 'deployments',
  kind: 'Deployment',
  singular: 'deployment',
  namespaced: true,
  verbs: [],
  shortNames: []
};
const table: KubeTableResult = {
  resource: info,
  columns: [{ name: 'Name', type: 'string', priority: 0 }],
  rows: [['a']],
  refs: [],
  objects: [],
  resourceVersion: '1'
};
const key = { group: 'apps', version: 'v1', resource: 'deployments' };
const settle = () => act(() => new Promise(r => setTimeout(r, 20)));

beforeEach(() => {
  let n = 0;
  batchListeners = 0;
  listResourcesMock.mockReset().mockResolvedValue(table);
  watchStartMock.mockReset().mockImplementation(() => Promise.resolve({ watchId: `w${++n}` }));
  watchStopMock.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('useKubeList effect dependencies', () => {
  it('under <StrictMode> leaves one subscription and one live watch', async () => {
    const { result, unmount } = renderHook(
      () => useKubeList({ clusterId: 'c1', key, namespace: 'default' }),
      { wrapper: StrictMode }
    );
    await settle();
    expect(result.current.live).toBe(true);
    expect(batchListeners).toBe(1);
    // Every watch that was started and is not the last one has been stopped again.
    expect(watchStartMock.mock.calls.length - watchStopMock.mock.calls.length).toBe(1);
    unmount();
    expect(batchListeners).toBe(0);
  });

  it('does not read again when options are re-passed as a new object with the same values', async () => {
    const { rerender } = renderHook((options: UseKubeListOptions) => useKubeList(options), {
      initialProps: { clusterId: 'c1', key: { ...key }, namespace: 'default' }
    });
    await settle();
    expect(listResourcesMock).toHaveBeenCalledTimes(1);
    rerender({ clusterId: 'c1', key: { ...key }, namespace: 'default' });
    await settle();
    expect(listResourcesMock).toHaveBeenCalledTimes(1);
    expect(watchStartMock).toHaveBeenCalledTimes(1);
  });

  it('reads once more for another namespace, dropping the old rows and starting from loading', async () => {
    const { result, rerender } = renderHook((options: UseKubeListOptions) => useKubeList(options), {
      initialProps: { clusterId: 'c1', key, namespace: 'one' }
    });
    await settle();
    expect(result.current.list?.rows).toEqual([['a']]);
    listResourcesMock.mockImplementation(() => new Promise(() => undefined));
    rerender({ clusterId: 'c1', key, namespace: 'two' });
    expect(result.current.list).toBeNull();
    expect(result.current.loading).toBe(true);
    expect(result.current.live).toBe(false);
    expect(listResourcesMock).toHaveBeenCalledTimes(2);
  });

  it('clears everything when it is turned off', async () => {
    const { result, rerender } = renderHook((options: UseKubeListOptions) => useKubeList(options), {
      initialProps: { clusterId: 'c1', key, enabled: true }
    });
    await settle();
    expect(result.current.live).toBe(true);
    rerender({ clusterId: 'c1', key, enabled: false });
    expect(result.current.list).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(result.current.live).toBe(false);
    expect(watchStopMock).toHaveBeenCalledWith('c1', 'w1');
  });
});
